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
  applyCircuitBreaker,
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
import type { ProjectTask, ProviderLimit, StudioProjectState } from '@/lib/types';
import { insertProjectMessage } from '@/lib/chat/project';
import { normalizeTitleKey, titlesSimilar } from '@/lib/live/title-keys';
import { isApprovalMessage } from '@/lib/live/approval';
import { loadProviderLimit } from '@/lib/limits/store';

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
const MAX_PLAN_OUTPUT_TOKENS = 8192;
const DEFAULT_PLAN_OUTPUT_TOKENS = 4096;
const PLAN_OUTPUT_TPM_MARGIN = 500;
const PLAN_OUTPUT_MIN_TOKENS = 2048;

/**
 * Teto de saída efetivo do planejador: igual ao do turno — o pedido + o
 * teto de saída + margem cabem no TPM conhecido do modelo, para o plano
 * não ser cortado no meio do JSON. Sem limite conhecido (sem linha em
 * provider_limits, ou linha sem saída máxima nem TPM), mantém 4096, o
 * teto fixo antigo. O piso de 2048 garante espaço para o modelo pensar
 * + responder. Puro — testável.
 *
 * Provado 2026-12-11 03:11: o plano do "Battle 2d teste" (9 tarefas) foi
 * cortado no teto fixo de 4096 — Groq 20b, provider_400 json_validate_failed
 * com failed_generation cortado no meio do JSON — enquanto o plano que deu
 * certo às 03:12 usou 4372 tokens.
 */
export function effectivePlanOutputCap(promptTokens: number, limit: ProviderLimit | null): number {
  if (!limit || (!limit.maxOutputTokens && !limit.tpmLimit)) {
    return DEFAULT_PLAN_OUTPUT_TOKENS;
  }
  let cap = MAX_PLAN_OUTPUT_TOKENS;
  if (limit.maxOutputTokens) cap = Math.min(cap, limit.maxOutputTokens);
  if (limit.tpmLimit) {
    cap = Math.min(
      cap,
      Math.max(PLAN_OUTPUT_MIN_TOKENS, limit.tpmLimit - promptTokens - PLAN_OUTPUT_TPM_MARGIN)
    );
  }
  return cap;
}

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
    const titleKey = normalizeTitleKey(title);
    if (titles.has(titleKey)) {
      return { error: `Há duas tarefas com o mesmo título (“${title}”).` };
    }
    titles.add(titleKey);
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

/**
 * Higieniza as dependências de um plano já com ids: some qualquer
 * dependsOn que não aponte para uma tarefa real (do próprio plano ou
 * já existente no jogo) e qualquer autodependência. Nunca lança; uma
 * dependência fantasma não invalida o plano — só é descartada.
 *
 * Provado 2026-12-11 ~04:51: o "Battle 2d teste" travou em "Nenhuma
 * tarefa elegível" porque a tarefa 5 ("Power-up collection for path
 * opening", task-84cdb6bf) dependia de "task-1baf460f", um id que não
 * existe no projeto — o planejador inventou o código ao juntar os dois
 * planos do debate. Como o seletor de turno só considera elegível a
 * tarefa cujas dependências estão concluídas, a cadeia 5→6→7 ficou
 * bloqueada para sempre. Devolve quantas dependências foram removidas
 * para o plano poder registrar o ocorrido na Equipe. Pura — testável.
 */
export function sanitizeTaskDependencies(
  tasks: ProjectTask[],
  existingTaskIds: Iterable<string> = []
): { tasks: ProjectTask[]; dropped: number } {
  const valid = new Set<string>(existingTaskIds);
  for (const t of tasks) valid.add(t.id);
  let dropped = 0;
  const cleaned = tasks.map((t) => {
    const deps = t.dependsOn.filter((dep) => {
      if (dep === t.id) {
        dropped++;
        return false;
      }
      if (!valid.has(dep)) {
        dropped++;
        return false;
      }
      return true;
    });
    return deps.length === t.dependsOn.length ? t : { ...t, dependsOn: deps };
  });
  return { tasks: cleaned, dropped };
}

export function toProjectTasks(
  drafts: PlanTaskDraft[],
  state: StudioProjectState
): { tasks: ProjectTask[]; droppedDependencies: number } {
  const baseOrder =
    state.tasks.reduce((m, t) => Math.max(m, t.sequenceOrder), 0) + 1;
  // Um pedido repetido não duplica as tarefas: ignora rascunhos cujo
  // título já existe no jogo — igual OU parecido (o dedupe exato já foi
  // enganado por um hífen unicode: "On‑screen" vs "On-screen"). Vale
  // também dentro do próprio plano.
  const kept: { d: PlanTaskDraft; i: number }[] = [];
  for (let i = 0; i < drafts.length; i++) {
    const d = drafts[i]!;
    if (state.tasks.some((t) => titlesSimilar(t.title, d.title))) continue;
    if (kept.some((k) => titlesSimilar(k.d.title, d.title))) continue;
    kept.push({ d, i });
  }
  const keptIndices = new Set(kept.map((k) => k.i));
  const ids = new Map(kept.map((k) => [k.i, `task-${crypto.randomUUID().slice(0, 8)}`]));
  const built = kept.map(({ d, i }, j) => {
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
      qualityRetryUsed: false,
      lastQualityError: null,
    };
  });
  // Última trava da validação do plano: nenhum id fantasma sai daqui.
  // Os índices de depends_on já foram resolvidos para ids acima, mas a
  // fusão dos dois planos do debate pode trazer um id que não existe no
  // jogo (Battle 2d teste, tarefa 5 → task-1baf460f) — e uma dependência
  // assim trava a cadeia inteira no seletor de turno. Depender de uma
  // tarefa já existente no jogo continua válido (ex.: tarefa nova que
  // continua um trabalho concluído).
  const { tasks, dropped } = sanitizeTaskDependencies(
    built,
    state.tasks.map((t) => t.id)
  );
  return { tasks, droppedDependencies: dropped };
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
  /** 'start_turn': a mensagem era uma aprovação e há tarefas pendentes — o cliente dispara o turno. 'no_tasks': aprovação sem nada pendente. */
  action?: 'start_turn' | 'no_tasks';
  pendingCount?: number;
  /** Resumo curto do debate (dois planejadores em paralelo), para a Equipe. */
  debateNote?: string;
}

interface PlanAttemptSuccess {
  ok: true;
  agent: AgentWithUsage;
  drafts: PlanTaskDraft[];
}

interface PlanAttemptFailure {
  ok: false;
  agent: AgentWithUsage;
  failure: { name: string; message: string };
  persistentNote?: string;
  /** Segredo de criptografia ausente: falha de configuração, não do agente. */
  fatal503?: boolean;
}

type PlanAttempt = PlanAttemptSuccess | PlanAttemptFailure;

/**
 * Uma tentativa de planejamento com um agente: chama o modelo, valida o
 * plano e devolve os rascunhos (sem gravar nada). Os efeitos colaterais
 * de cada tentativa (evento de uso, cooldown, pausa automática) ficam
 * aqui, para o debate em paralelo poder rodar duas tentativas ao mesmo
 * tempo sem compartilhar estado mutável.
 */
async function attemptPlan(
  ctx: UserClient,
  projectId: string,
  state: StudioProjectState,
  trimmed: string,
  agent: AgentWithUsage,
  timeoutMs: number
): Promise<PlanAttempt> {
  const { supabase, user } = ctx;
  let row: AgentRow | null;
  try {
    row = await getAgentWithKey(supabase, agent.id);
  } catch {
    row = null;
  }
  if (!row) {
    return { ok: false, agent, failure: { name: agent.displayName, message: 'Agente não encontrado.' } };
  }
  let apiKey: string;
  try {
    apiKey = decryptApiKey(row.apiKeyEnc);
  } catch (error) {
    if (error instanceof KeysSecretMissingError) {
      return { ok: false, agent, failure: { name: row.displayName, message: error.message }, fatal503: true };
    }
    return { ok: false, agent, failure: { name: row.displayName, message: 'Não consegui ler a chave salva deste agente.' } };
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
  // Limite real do modelo (tabela provider_limits): o teto de saída do
  // planejador cabe no TPM conhecido — o teto fixo de 4096 cortava o
  // plano no meio do JSON (Battle 2d teste, 03:11 UTC).
  const providerLimit = await loadProviderLimit(
    supabase,
    row.providerKind,
    row.modelName,
    row.baseUrl ?? ''
  );
  const promptTokens = Math.ceil((system.length + userPrompt.length) / 4);
  const maxOutputTokens = effectivePlanOutputCap(promptTokens, providerLimit);
  let result;
  try {
    result = await invoke(config, {
      system,
      messages: [{ role: 'user', content: userPrompt }],
      maxOutputTokens,
      lowThinking: true,
      jsonSchema: PLAN_JSON_SCHEMA,
      timeoutMs,
    });
  } catch (error) {
    const code = errorCodeOf(error);
    const providerDetail =
      error instanceof Error && error.message ? error.message.slice(0, 500) : '';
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
      errorDetail: providerDetail,
    });
    if (error && typeof error === 'object' && 'retryAfterSeconds' in error) {
      const seconds = (error as { retryAfterSeconds: number }).retryAfterSeconds ?? 60;
      await updateAgent(supabase, row.id, {
        cooldownUntil: new Date(Date.now() + seconds * 1000).toISOString(),
      });
    }
    const reason = translateErrorCode(code);
    let persistentNote: string | undefined;
    // Erro persistente (sem créditos, chave inválida, modelo inexistente)
    // não se resolve sozinho: pausa o agente para ele não ser o primeiro
    // escolhido em todo plano e falhar sempre. Reative na aba APIs depois
    // de resolver (ex.: recarregar créditos).
    const persistentReason = PERSISTENT_PLANNER_REASON[code];
    if (persistentReason) {
      try {
        await updateAgent(supabase, row.id, { isEnabled: false });
        persistentNote = `${row.displayName} foi pausado automaticamente (${persistentReason}).`;
      } catch {
        /* a pausa é um detalhe; o debate continua */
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
        /* o debate continua mesmo sem o cooldown */
      }
    }
    return { ok: false, agent, failure: { name: row.displayName, message: reason }, persistentNote };
  }
  // Fase 1, item 4: o evento de uso só é gravado DEPOIS da validação —
  // antes, um plano inválido (JSON quebrado) contava como sucesso na base
  // (ok: true) porque a gravação vinha logo após o invoke. Agora o plano
  // inválido grava ok: false, error_code 'invalid_response' e o detalhe.
  let parsed: unknown;
  let parseError: string | null = null;
  try {
    parsed = extractJson(result.text);
  } catch {
    parseError = 'O planejador não respondeu em JSON válido.';
  }
  const validated = parseError === null ? validatePlan(parsed) : null;
  const validationError =
    parseError ?? (validated !== null && 'error' in validated ? validated.error : null);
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
    ok: validationError === null,
    ...(validationError === null
      ? {}
      : { errorCode: 'invalid_response', errorDetail: validationError }),
  });
  if (parseError !== null) {
    return { ok: false, agent, failure: { name: row.displayName, message: parseError } };
  }
  if (validated === null || 'error' in validated) {
    return { ok: false, agent, failure: { name: row.displayName, message: `Plano inválido: ${validated !== null ? validated.error : 'Plano inválido.'}` } };
  }
  return { ok: true, agent, drafts: validated.tasks };
}

/**
 * Fusão dos planos do debate: une as tarefas dos dois planejadores,
 * tirando as duplicadas (título igual ou parecido) e ficando com a
 * versão mais completa quando há duas do mesmo assunto. Corta no
 * máximo de tarefas por plano.
 */
function mergePlanDrafts(plans: PlanTaskDraft[][]): { drafts: PlanTaskDraft[]; duplicatesRemoved: number } {
  const merged: PlanTaskDraft[] = [];
  let duplicatesRemoved = 0;
  for (const drafts of plans) {
    for (const d of drafts) {
      const idx = merged.findIndex((m) => titlesSimilar(m.title, d.title));
      if (idx >= 0) {
        duplicatesRemoved++;
        const existing = merged[idx]!;
        if (
          d.acceptanceCriteria.length > existing.acceptanceCriteria.length ||
          (d.acceptanceCriteria.length === existing.acceptanceCriteria.length &&
            d.description.length > existing.description.length)
        ) {
          merged[idx] = d;
        }
        continue;
      }
      merged.push(d);
    }
  }
  return { drafts: merged.slice(0, MAX_TASKS_PER_PLAN), duplicatesRemoved };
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
  // Disjuntor (Fase 1, item 3): antes de escolher, quem falhou 2x seguidas
  // nos últimos 60 min ganha cooldown de 30 min e sai desta seleção.
  agents = await applyCircuitBreaker(supabase, agents);

  const res = await runOnProject(projectId, async (state) => {
    // "Sim / aprovo / pode começar" não é um pedido novo: é a ordem de
    // construir. Não planeja nada — o cliente dispara o turno com as
    // tarefas pendentes (ou avisa que não há nada para construir).
    // A resposta não traz `state`, então o runOnProject não grava nada.
    if (isApprovalMessage(trimmed)) {
      const pending = state.tasks.filter(
        (t) => t.status === 'pending' || t.status === 'assigned'
      );
      if (pending.length > 0) {
        return NextResponse.json({ action: 'start_turn', pendingCount: pending.length });
      }
      return NextResponse.json({ action: 'no_tasks', pendingCount: 0 });
    }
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
    // Debate em paralelo: os dois primeiros candidatos planejam AO MESMO
    // TEMPO (Promise.all) — cada um propõe um plano e a fusão une os dois
    // com dedupe. Se só há um candidato, é ele sozinho. A execução
    // continua sequencial por arquivo (dois agentes não podem escrever o
    // mesmo arquivo ao mesmo tempo sem quebrar o código).
    // Orçamento da função: ~9s úteis. As duas tentativas rodam juntas,
    // cada uma com teto de 4s (na Edge são 60s — ver _shared/planner.ts).
    const remainingMs = 9000 - (Date.now() - startedAt);
    const timeoutMs = Math.max(1500, Math.min(4000, remainingMs));
    const planners = candidates.slice(0, 2);
    const results = await Promise.all(
      planners.map((agent) => attemptPlan(ctx, projectId, state, trimmed, agent, timeoutMs))
    );
    const successes = results.filter(
      (r): r is PlanAttemptSuccess => r.ok
    );
    const fatal503 = results.find(
      (r): r is PlanAttemptFailure => !r.ok && !!r.fatal503
    );
    if (fatal503 && successes.length === 0) {
      return NextResponse.json(
        { ok: false, error: fatal503.failure.message },
        { status: 503 }
      );
    }
    if (successes.length === 0) {
      const detail = results
        .filter((r): r is PlanAttemptFailure => !r.ok)
        .map((r) => `${r.failure.name}: ${r.failure.message}`)
        .join(' · ');
      return NextResponse.json(
        { error: `Nenhum agente conseguiu planejar: ${detail}` },
        { status: 502 }
      );
    }
    const pausedNotes = results
      .filter((r): r is PlanAttemptFailure => !r.ok && !!r.persistentNote)
      .map((r) => r.persistentNote as string);
    const { drafts, duplicatesRemoved } = mergePlanDrafts(
      successes.map((s) => s.drafts)
    );
    // Auto-limpeza: se o jogo já tem tarefas com o mesmo título (plano
    // duplicado de um pedido repetido), mantém só a primeira de cada —
    // o epoch #3 ficou com as 8 tarefas duplicadas assim. A comparação
    // agora é por semelhança (hífen unicode não engana mais).
    const dedupedTasks: ProjectTask[] = [];
    for (const t of state.tasks) {
      if (dedupedTasks.some((kept) => titlesSimilar(kept.title, t.title))) continue;
      dedupedTasks.push(t);
    }
    const cleanState = { ...state, tasks: dedupedTasks };
    const { tasks, droppedDependencies } = toProjectTasks(drafts, cleanState);
    const lead = successes[0]!.agent;
    const skippedNote = pausedNotes.length > 0 ? ` ${pausedNotes.join(' ')}` : '';
    let debateNote =
      results.length > 1
        ? successes.length > 1
          ? ` Debate: ${successes.map((s) => `${s.agent.displayName} propôs ${s.drafts.length}`).join(' e ')} — uni os dois planos em ${tasks.length} ${tasks.length === 1 ? 'tarefa' : 'tarefas'}${duplicatesRemoved > 0 ? ` (${duplicatesRemoved} duplicada(s) removida(s))` : ''}.`
          : ` Debate: ${results.filter((r) => !r.ok).map((r) => r.agent.displayName).join(' e ')} não conseguiu planejar — segui com o plano do ${lead.displayName}.`
        : '';
    // Uma linha na Equipe quando o plano trouxe dependência fantasma —
    // a usuária vê que algo foi descartado, sem o plano falhar por isso.
    if (droppedDependencies > 0) {
      debateNote += ` Removi ${droppedDependencies} ${droppedDependencies === 1 ? 'dependência' : 'dependências'} que apontava(m) para uma tarefa inexistente.`;
    }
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
      agentId: lead.id,
      actorType: 'agent' as const,
      layer: 'raw' as const,
      eventType: 'plan_created',
      summary:
        tasks.length === 0
          ? `${lead.displayName} revisou o pedido — as tarefas já existiam.`
          : `${lead.displayName} planejou ${tasks.length} ${tasks.length === 1 ? 'tarefa' : 'tarefas'} a partir do pedido.`,
      createdAt: now,
    };
    return NextResponse.json({
      state: { ...state, status: tasks.length > 0 ? 'active' : state.status, tasks: [...dedupedTasks, ...tasks], events: [newEvent, ...state.events] },
      tasks,
      summary,
      agentName: lead.displayName,
      agentId: lead.id,
      message: summary,
      skippedNote: skippedNote.trim(),
      debateNote: debateNote.trim(),
    });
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

  let data: {
    tasks?: ProjectTask[];
    summary?: string;
    agentName?: string;
    agentId?: string;
    skippedNote?: string;
    debateNote?: string;
    action?: 'start_turn' | 'no_tasks';
    pendingCount?: number;
  };
  try {
    data = (await res.clone().json()) as typeof data;
  } catch {
    return { ok: false, error: 'Falha ao ler o resultado do planejamento.', status: 500 };
  }
  // Aprovação ("sim / aprovo / pode começar"): não há plano novo — o
  // cliente dispara o turno com as tarefas pendentes. Só confirma no
  // Pedidos que a ordem foi entendida.
  if (data.action === 'start_turn' || data.action === 'no_tasks') {
    const ack =
      data.action === 'start_turn'
        ? `Combinado — começando a construir agora (${data.pendingCount ?? 0} ${(data.pendingCount ?? 0) === 1 ? 'tarefa pendente' : 'tarefas pendentes'}).`
        : 'Não há tarefas pendentes para construir. Me diga o que você quer mudar que eu planejo.';
    try {
      await insertProjectMessage(supabase, user.id, projectId, 'pedidos', {
        authorType: 'system',
        authorName: 'Sistema',
        content: ack,
      });
    } catch (error) {
      console.error('[pedidos] falha ao gravar confirmação:', error instanceof Error ? error.message : error);
    }
    return { ok: true, action: data.action, pendingCount: data.pendingCount ?? 0, tasks: [], summary: ack };
  }
  const tasks = data.tasks ?? [];
  const summary = data.summary ?? '';
  const agentName = data.agentName ?? 'Planejador';
  const agentId = data.agentId ?? null;
  const skippedNote = data.skippedNote ? ` ${data.skippedNote}` : '';
  const debateNote = data.debateNote ? ` ${data.debateNote}` : '';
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
      content: `${agentName} planejou ${tasks.length} ${tasks.length === 1 ? 'tarefa' : 'tarefas'}: ${tasks.map((t) => t.title).join(' · ')}${skippedNote}${debateNote}`,
      meta: { tag: 'planejamento' },
    });
  } catch (error) {
    console.error('[pedidos] falha ao gravar resumo do plano:', error instanceof Error ? error.message : error);
  }
  return { ok: true, tasks, summary, agentName, agentId, debateNote: debateNote.trim() };
}
