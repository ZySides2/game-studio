/**
 * Planejador da Fase 4 (briefing, seção 8.1).
 *
 * Entrada: pedido da usuária + estado atual + invariantes.
 * Saída: lista de tarefas validada por schema (fatias verticais jogáveis,
 * `depends_on` só para tarefas anteriores da mesma lista, contrato de
 * interface, critérios de aceitação, ≤ ~200 linhas de mudança por tarefa,
 * ES Modules desde a primeira). Qualquer agente pode planejar/replanejar.
 *
 * O fluxo completo (`runPlannerFlow`) escolhe o planejador (menor % do
 * orçamento do dia, preferência por quem tem a capacidade `planning`),
 * chama o modelo, valida, grava as tarefas com `runOnProject` e resume
 * o plano nos chats de Pedidos e Equipe.
 */
import { NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { runOnProject } from '@/lib/projects/store';
import {
  attachTodayUsage,
  computeCostUsd,
  getAgentWithKey,
  listAgents,
  recordUsageEvent,
  todayUsageByAgent,
  updateAgent,
  type AgentRow,
  type AgentWithUsage,
} from '@/lib/agents/store';
import { decryptApiKey, KeysSecretMissingError } from '@/lib/crypto/keys';
import {
  errorCodeOf,
  invoke,
  translateErrorCode,
  type AgentConfig,
} from '@/lib/providers/adapters';
import type { ProjectTask, StudioProjectState } from '@/lib/types';
import { insertProjectMessage } from '@/lib/chat/project';

type UserClient = NonNullable<Awaited<ReturnType<typeof getUserClient>>>;

export interface PlanTaskDraft {
  title: string;
  description: string;
  dependsOn: string[];
  interfaceContract: Record<string, string>;
  acceptanceCriteria: string[];
}

const MAX_TASKS_PER_PLAN = 8;
const MAX_FILE_SNIPPET = 1500;
const MAX_PLAN_FILES = 6;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown, max = 1000): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max;
}

/** Extrai o JSON da resposta (aceita ```json ... ``` ou texto cru). */
export function extractJson(text: string): unknown {
  const cleaned = text
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('A resposta não trouxe JSON.');
  return JSON.parse(cleaned.slice(start, end + 1));
}

/**
 * Valida o plano devolvido pelo modelo. `depends_on` usa índices (0-based)
 * dentro da própria lista — só pode apontar para tarefas anteriores, o que
 * impede ciclos. Devolve os rascunhos ou o motivo da rejeição.
 */
export function validatePlan(raw: unknown): { tasks: PlanTaskDraft[] } | { error: string } {
  if (!isRecord(raw) || !Array.isArray(raw.tasks)) {
    return { error: 'O plano não veio no formato esperado (falta a lista de tarefas).' };
  }
  const list = raw.tasks as unknown[];
  if (list.length === 0) return { error: 'O plano veio vazio (nenhuma tarefa).' };
  if (list.length > MAX_TASKS_PER_PLAN) {
    return { error: `O plano trouxe ${list.length} tarefas (máximo ${MAX_TASKS_PER_PLAN}).` };
  }
  const titles = new Set<string>();
  const drafts: PlanTaskDraft[] = [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (!isRecord(t)) return { error: `A tarefa ${i + 1} não veio no formato esperado.` };
    if (!isNonEmptyString(t.title, 120)) {
      return { error: `A tarefa ${i + 1} está sem título válido.` };
    }
    const title = (t.title as string).trim();
    if (titles.has(title.toLowerCase())) {
      return { error: `Há duas tarefas com o mesmo título (“${title}”).` };
    }
    titles.add(title.toLowerCase());
    // Modelos menores (ex.: Groq 20b) às vezes devolvem campos frouxos —
    // critério vazio, contrato ausente, depends_on inválido. Em vez de
    // jogar o plano inteiro fora (e o pedido falhar), normaliza o que dá
    // para salvar: só o título é inegociável.
    const description = isNonEmptyString(t.description, 600)
      ? (t.description as string).trim()
      : title;
    const rawDeps = Array.isArray(t.depends_on) ? (t.depends_on as unknown[]) : [];
    const deps = rawDeps.filter(
      (dep): dep is number => Number.isInteger(dep) && (dep as number) >= 0 && (dep as number) < i
    );
    const contract: Record<string, string> = {};
    if (isRecord(t.interface_contract)) {
      for (const [k, v] of Object.entries(t.interface_contract)) {
        if (isNonEmptyString(v, 300)) contract[k] = (v as string).trim();
      }
    }
    if (Object.keys(contract).length === 0) {
      contract.objetivo = 'Concluir a tarefa mantendo o jogo funcionando.';
    }
    const rawCriteria =
      typeof t.acceptance_criteria === 'string'
        ? [t.acceptance_criteria]
        : Array.isArray(t.acceptance_criteria)
          ? (t.acceptance_criteria as unknown[])
          : [];
    const criteria = rawCriteria
      .filter((c): c is string => isNonEmptyString(c, 200))
      .map((c) => c.trim())
      .slice(0, 5);
    if (criteria.length === 0) {
      criteria.push('A tarefa está concluída e o jogo continua funcionando.');
    }
    drafts.push({
      title,
      description,
      dependsOn: [],
      interfaceContract: contract,
      acceptanceCriteria: criteria,
    });
    // Guarda os índices para resolver depois de validar todas.
    (drafts[i] as unknown as { _deps: number[] })._deps = deps;
  }
  return { tasks: drafts };
}

function toProjectTasks(drafts: PlanTaskDraft[], state: StudioProjectState): ProjectTask[] {
  const baseOrder =
    state.tasks.reduce((m, t) => Math.max(m, t.sequenceOrder), 0) + 1;
  // Um pedido repetido não duplica as tarefas: ignora títulos que já
  // existem no jogo (a usuária mandou o mesmo pedido duas vezes seguidas).
  const existingTitles = new Set(
    state.tasks.map((t) => t.title.trim().toLowerCase())
  );
  const kept = drafts
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => !existingTitles.has(d.title.trim().toLowerCase()));
  const keptIndices = new Set(kept.map((k) => k.i));
  const ids = new Map(kept.map((k) => [k.i, `task-${crypto.randomUUID().slice(0, 8)}`]));
  return kept.map(({ d, i }, j) => {
    const deps = (d as unknown as { _deps?: number[] })._deps ?? [];
    return {
      id: ids.get(i)!,
      sequenceOrder: baseOrder + j,
      title: d.title,
      description: d.description,
      dependsOn: deps
        .filter((idx) => keptIndices.has(idx))
        .map((idx) => ids.get(idx)!),
      requiredCapabilities: ['code'],
      interfaceContract: d.interfaceContract,
      acceptanceCriteria: d.acceptanceCriteria,
      status: 'pending' as const,
      assignedAgentId: null,
      attemptCount: 0,
      maxAttempts: 3,
      harnessFailureCount: 0,
      maxHarnessFailures: 2,
      lastFailureSource: 'none' as const,
      requireStrategyChange: false,
    };
  });
}

function buildPlanPrompt(state: StudioProjectState, request: string): { system: string; user: string } {
  const files = state.files
    .filter((f) => !f.isDeleted)
    .slice(0, MAX_PLAN_FILES)
    .map(
      (f) =>
        `- ${f.path} (v${f.currentVersion}):\n${f.content.slice(0, MAX_FILE_SNIPPET)}${f.content.length > MAX_FILE_SNIPPET ? '\n…(trecho cortado)' : ''}`
    )
    .join('\n');
  const existingTasks =
    state.tasks
      .map((t) => `- ${t.title} [${t.status}]`)
      .join('\n') || '(nenhuma tarefa ainda)';
  const system = `Você é o planejador de uma equipe multi-IA que constrói jogos HTML5. Quebre o pedido em fatias verticais jogáveis: cada tarefa entrega algo visível e testável no jogo. Regras: no máximo ${MAX_TASKS_PER_PLAN} tarefas; cada tarefa muda no máximo ~200 linhas; ES Modules desde a primeira (index.html + src/main.js como entrada, canvas #game 800x500, estado em window.__GAME_DEBUG__); depends_on usa índices 0-based dentro da lista, só para tarefas anteriores; interface_contract descreve os arquivos e o que cada um expõe; acceptance_criteria são verificáveis no navegador (1 a 5 por tarefa, nunca vazios); seja conciso — descrição e cada critério em 1 frase curta. Não repita as tarefas já existentes: a lista delas vem no pedido — se o que falta já está coberto por uma tarefa existente, mesmo com outro nome, não crie uma tarefa nova para isso; planeje só o que ainda não existe. Responda apenas com JSON válido no formato {"tasks":[{"title":"...","description":"...","depends_on":[0],"interface_contract":{"src/main.js":"..."},"acceptance_criteria":["..."]}]}}.`;
  const user = `Pedido: ${request}\n\nInvariantes do projeto (não quebrar): ${state.invariants.join('; ')}\n\nTarefas existentes:\n${existingTasks}\n\nArquivos atuais:\n${files || '(nenhum arquivo ainda)'}`;
  return { system, user };
}

const PLAN_JSON_SCHEMA = {
  type: 'object',
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          description: { type: 'string' },
          depends_on: { type: 'array', items: { type: 'integer' } },
          interface_contract: { type: 'object' },
          acceptance_criteria: { type: 'array', items: { type: 'string' } },
        },
        required: ['title', 'description', 'depends_on', 'interface_contract', 'acceptance_criteria'],
      },
    },
  },
  required: ['tasks'],
};

/**
 * Candidatos ao planejamento, ordenados: menor % do orçamento do dia
 * primeiro, preferência por quem tem a capacidade `planning`, desempate por
 * quem está há mais tempo sem ser despachado. O planejador tenta em ordem
 * (failover): se um cai por erro do provedor, o próximo assume.
 */
function rankPlannerCandidates(
  agents: AgentWithUsage[],
  lastDispatchedById: Map<string, string | null>
): AgentWithUsage[] {
  const eligible = agents.filter((a) => {
    if (!a.isEnabled) return false;
    if (a.status === 'paused' || a.status === 'exhausted' || a.status === 'warning') return false;
    if (a.status === 'cooldown') return false;
    return true;
  });
  if (eligible.length === 0) return [];
  const withPlanning = eligible.filter((a) => a.capabilities.includes('planning'));
  const pool = withPlanning.length > 0 ? withPlanning : eligible;
  pool.sort((a, b) => {
    // Quem já entregou hoje vai primeiro: falhas não somam tokens, então
    // um agente que só falha ficaria em 0% para sempre e seria sempre o
    // primeiro escolhido — queimando o orçamento de tempo do plano com
    // tentativas que não funcionam. Dentro de cada grupo, menor % primeiro.
    const pa = a.usedTodayTokens > 0 ? 0 : 1;
    const pb = b.usedTodayTokens > 0 ? 0 : 1;
    if (pa !== pb) return pa - pb;
    if (Math.abs(a.usedTodayPct - b.usedTodayPct) > 0.1) return a.usedTodayPct - b.usedTodayPct;
    const ta = lastDispatchedById.get(a.id);
    const tb = lastDispatchedById.get(b.id);
    return (ta ? new Date(ta).getTime() : 0) - (tb ? new Date(tb).getTime() : 0);
  });
  return pool;
}

const PERSISTENT_PLANNER_REASON: Record<string, string> = {
  no_credits: 'sem créditos no provedor',
  auth: 'chave inválida ou sem permissão',
  model_not_found: 'modelo não encontrado',
};

export interface PlannerFlowResult {
  ok: boolean;
  tasks?: ProjectTask[];
  summary?: string;
  agentName?: string;
  agentId?: string | null;
  error?: string;
  status?: number;
}

/**
 * Fluxo completo do planejador: escolhe o agente, chama o modelo, valida,
 * grava as tarefas e resume o plano nos chats. Não lança: devolve o erro.
 */
export async function runPlannerFlow(
  ctx: UserClient,
  projectId: string,
  request: string
): Promise<PlannerFlowResult> {
  const { supabase, user } = ctx;
  const trimmed = request.trim();
  if (!trimmed) return { ok: false, error: 'Escreva o pedido primeiro.', status: 400 };
  if (trimmed.length > 2000) {
    return { ok: false, error: 'Pedido muito longo (máximo de 2000 caracteres).', status: 400 };
  }

  let agents: AgentWithUsage[];
  try {
    const [all, usedToday] = await Promise.all([
      listAgents(supabase),
      todayUsageByAgent(supabase, user.id),
    ]);
    agents = attachTodayUsage(all, usedToday);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Erro ao listar agentes.',
      status: 500,
    };
  }

  const res = await runOnProject(projectId, async (state) => {
    const lastDispatchedById = new Map(
      state.agents.map((a) => [a.id, a.lastDispatchedAt] as [string, string | null])
    );
    // Failover: tenta os agentes em ordem. Se um cai por erro do provedor,
    // o próximo assume — é a promessa do estúdio: um bate no limite, outro
    // continua. Sem isso, um agente sem créditos (sempre com 0% do dia
    // usado, sempre o primeiro da fila) travava todo pedido.
    const candidates = rankPlannerCandidates(agents, lastDispatchedById);
    if (candidates.length === 0) {
      return NextResponse.json(
        { error: 'Nenhum agente disponível para planejar agora. Cadastre uma API na aba APIs ou aguarde o cooldown.' },
        { status: 400 }
      );
    }
    const startedAt = Date.now();
    const failures: { name: string; message: string }[] = [];
    const pausedNotes: string[] = [];
    const attempts = candidates.slice(0, 3);
    for (let attemptIdx = 0; attemptIdx < attempts.length; attemptIdx++) {
      const chosen = attempts[attemptIdx] as AgentWithUsage;
      // Orçamento da função: ~9s úteis. Tentativas intermediárias têm teto
      // curto (4s) para um provedor lento não comer tudo e o próximo (em
      // geral o Groq, rápido) ainda caber; a última usa o resto (até 8s).
      const remainingMs = 9000 - (Date.now() - startedAt);
      if (attemptIdx > 0 && remainingMs < 2000) break;
      const isLast = attemptIdx === attempts.length - 1;
      const timeoutMs = isLast
        ? Math.max(1500, Math.min(8000, remainingMs))
        : Math.max(1500, Math.min(4000, remainingMs));
      let row: AgentRow | null;
      try {
        row = await getAgentWithKey(supabase, chosen.id);
      } catch {
        row = null;
      }
      if (!row) {
        failures.push({ name: chosen.displayName, message: 'Agente não encontrado.' });
        continue;
      }
      let apiKey: string;
      try {
        apiKey = decryptApiKey(row.apiKeyEnc);
      } catch (error) {
        if (error instanceof KeysSecretMissingError) {
          return NextResponse.json({ ok: false, error: error.message }, { status: 503 });
        }
        failures.push({ name: row.displayName, message: 'Não consegui ler a chave salva deste agente.' });
        continue;
      }
      const config: AgentConfig = {
        id: row.id,
        displayName: row.displayName,
        providerKind: row.providerKind,
        baseUrl: row.baseUrl,
        modelName: row.modelName,
        apiKey,
      };
      const { system, user: userPrompt } = buildPlanPrompt(state, trimmed);
      let result;
      try {
        result = await invoke(config, {
          system,
          messages: [{ role: 'user', content: userPrompt }],
          maxOutputTokens: 4096,
          lowThinking: true,
          jsonSchema: PLAN_JSON_SCHEMA,
          timeoutMs,
        });
      } catch (error) {
        const code = errorCodeOf(error);
        await recordUsageEvent(supabase, {
          ownerId: user.id,
          agentId: row.id,
          agentName: row.displayName,
          providerKind: row.providerKind,
          modelName: row.modelName,
          projectId,
          kind: 'planejador',
          inputTokens: 0,
          outputTokens: 0,
          costUsd: null,
          ok: false,
          errorCode: code,
        });
        if (error && typeof error === 'object' && 'retryAfterSeconds' in error) {
          const seconds = (error as { retryAfterSeconds: number }).retryAfterSeconds ?? 60;
          await updateAgent(supabase, row.id, {
            cooldownUntil: new Date(Date.now() + seconds * 1000).toISOString(),
          });
        }
        const reason = translateErrorCode(code);
        failures.push({ name: row.displayName, message: reason });
        // Erro persistente (sem créditos, chave inválida, modelo inexistente)
        // não se resolve sozinho: pausa o agente para ele não ser o primeiro
        // escolhido em todo plano e falhar sempre. Reative na aba APIs depois
        // de resolver (ex.: recarregar créditos).
        const persistentReason = PERSISTENT_PLANNER_REASON[code];
        if (persistentReason) {
          try {
            await updateAgent(supabase, row.id, { isEnabled: false });
            pausedNotes.push(`${row.displayName} foi pausado automaticamente (${persistentReason}).`);
          } catch {
            /* a pausa é um detalhe; o failover continua */
          }
        }
        // Timeout: o provedor estava lento. Cooldown curto (5 min) para o
        // próximo pedido não tentar ele primeiro de novo (falhas não somam
        // tokens, então ele ficaria em 0% para sempre).
        if (code === 'timeout') {
          try {
            await updateAgent(supabase, row.id, {
              cooldownUntil: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
            });
          } catch {
            /* o failover continua mesmo sem o cooldown */
          }
        }
        // O teto de tempo da próxima tentativa é decidido no topo do loop.
        continue;
      }
      await recordUsageEvent(supabase, {
        ownerId: user.id,
        agentId: row.id,
        agentName: row.displayName,
        providerKind: row.providerKind,
        modelName: row.modelName,
        projectId,
        kind: 'planejador',
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        costUsd: computeCostUsd(
          result.usage.inputTokens,
          result.usage.outputTokens,
          row.priceInPer1m,
          row.priceOutPer1m
        ),
        ok: true,
      });

      let parsed: unknown;
      try {
        parsed = extractJson(result.text);
      } catch {
        failures.push({ name: row.displayName, message: 'O planejador não respondeu em JSON válido.' });
        continue;
      }
      const validated = validatePlan(parsed);
      if ('error' in validated) {
        failures.push({ name: row.displayName, message: `Plano inválido: ${validated.error}` });
        continue;
      }
      // Auto-limpeza: se o jogo já tem tarefas com o mesmo título (plano
      // duplicado de um pedido repetido), mantém só a primeira de cada —
      // o epoch #3 ficou com as 8 tarefas duplicadas assim.
      const seenTitles = new Set<string>();
      const dedupedTasks = state.tasks.filter((t) => {
        const key = t.title.trim().toLowerCase();
        if (seenTitles.has(key)) return false;
        seenTitles.add(key);
        return true;
      });
      const cleanState = { ...state, tasks: dedupedTasks };
      const tasks = toProjectTasks(validated.tasks, cleanState);
      const skippedNote = pausedNotes.length > 0 ? ` ${pausedNotes.join(' ')}` : '';
      const summary =
        tasks.length === 0
          ? `Essas tarefas já existem no jogo — nada de novo para planejar.${skippedNote}`
          : `Vou fazer isso em ${tasks.length} ${tasks.length === 1 ? 'tarefa' : 'tarefas'}: ${tasks
              .map((t, i) => `${i + 1}. ${t.title}`)
              .join('; ')}. Começando pela primeira.${skippedNote}`;
      const now = new Date().toISOString();
      const newEvent = {
        id: `evt-${crypto.randomUUID()}`,
        taskId: tasks[0]?.id ?? null,
        agentId: row.id,
        actorType: 'agent' as const,
        layer: 'raw' as const,
        eventType: 'plan_created',
        summary:
          tasks.length === 0
            ? `${row.displayName} revisou o pedido — as tarefas já existiam.`
            : `${row.displayName} planejou ${tasks.length} ${tasks.length === 1 ? 'tarefa' : 'tarefas'} a partir do pedido.`,
        createdAt: now,
      };
      return NextResponse.json({
        state: { ...state, tasks: [...dedupedTasks, ...tasks], events: [newEvent, ...state.events] },
        tasks,
        summary,
        agentName: row.displayName,
        agentId: row.id,
        message: summary,
        skippedNote: skippedNote.trim(),
      });
    }
    const detail = failures.map((f) => `${f.name}: ${f.message}`).join(' · ');
    return NextResponse.json(
      { error: `Nenhum agente conseguiu planejar: ${detail}` },
      { status: 502 }
    );
  });

  if (!res.ok) {
    let error = 'Falha ao planejar.';
    try {
      const data = (await res.clone().json()) as { error?: string };
      if (data.error) error = data.error;
    } catch {
      /* mantém a mensagem padrão */
    }
    return { ok: false, error, status: res.status };
  }

  let data: { tasks?: ProjectTask[]; summary?: string; agentName?: string; agentId?: string; skippedNote?: string };
  try {
    data = (await res.clone().json()) as typeof data;
  } catch {
    return { ok: false, error: 'Falha ao ler o resultado do planejamento.', status: 500 };
  }
  const tasks = data.tasks ?? [];
  const summary = data.summary ?? '';
  const agentName = data.agentName ?? 'Planejador';
  const agentId = data.agentId ?? null;
  const skippedNote = data.skippedNote ? ` ${data.skippedNote}` : '';
  try {
    await insertProjectMessage(supabase, user.id, projectId, 'pedidos', {
      authorType: 'agent',
      agentId,
      authorName: agentName,
      content: summary,
    });
    await insertProjectMessage(supabase, user.id, projectId, 'equipe', {
      authorType: 'agent',
      agentId,
      authorName: agentName,
      content: `${agentName} planejou ${tasks.length} ${tasks.length === 1 ? 'tarefa' : 'tarefas'}: ${tasks.map((t) => t.title).join(' · ')}${skippedNote}`,
      meta: { tag: 'planejamento' },
    });
  } catch (error) {
    console.error('[pedidos] falha ao gravar resumo do plano:', error instanceof Error ? error.message : error);
  }
  return { ok: true, tasks, summary, agentName, agentId };
}
