import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { loadProject, runOnProject } from '@/lib/projects/store';
import type { ProjectTask, StudioProjectState } from '@/lib/types';
import { titlesSimilar } from '@/lib/live/title-keys';
import {
  applyCircuitBreaker,
  attachTodayUsage,
  computeCostUsd,
  getAgentWithKey,
  listAgents,
  recordUsageEvent,
  todayUsageByAgent,
  type AgentWithUsage,
} from '@/lib/agents/store';
import { decryptApiKey, KeysSecretMissingError } from '@/lib/crypto/keys';
import {
  errorCodeOf,
  invoke,
  translateErrorCode,
  type AgentConfig,
} from '@/lib/providers/adapters';
import { extractJson } from '@/lib/live/planner';
import { insertProjectMessage } from '@/lib/chat/project';

/**
 * Rodada de revisão (debate, briefing seção 7 — v1: revisão do plano).
 *
 * Depois que o planejador cria as tarefas, OUTRO agente revisa o plano e
 * APLICA os ajustes na hora (adicionar, remover ou unir tarefas) — a
 * revisão nunca pergunta nada à usuária nem pede confirmação; o que ela
 * mudou aparece na Equipe. É o "trabalharem juntas": uma IA corrige o
 * trabalho da outra em vez de só executar em sequência.
 *
 * Chamado pelo cliente após um plano bem-sucedido (aguardado, com limite
 * generoso — a revisão agora muda tarefas e o turno só começa depois
 * dela). Falha silenciosa: o plano continua valendo e o turno começa
 * mesmo assim.
 */
export const maxDuration = 10;

/**
 * Ação concreta da revisão sobre o plano. A revisão AGE: em vez de
 * pedir confirmação ("peça o ajuste no Pedidos"), ela devolve ações
 * que o servidor aplica na hora — adicionar, remover ou unir tarefas.
 * Nunca remove tarefa concluída.
 */
interface ReviewAction {
  type: 'add' | 'remove' | 'merge';
  title?: string;
  titles?: string[];
  description?: string;
  acceptance_criteria?: string[];
}

function isReviewAction(v: unknown): v is ReviewAction {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    ((v as { type?: unknown }).type === 'add' ||
      (v as { type?: unknown }).type === 'remove' ||
      (v as { type?: unknown }).type === 'merge')
  );
}

function applyReviewActions(
  state: StudioProjectState,
  actions: ReviewAction[]
): { state: StudioProjectState; applied: string[] } {
  let tasks = [...state.tasks];
  const applied: string[] = [];
  const baseOrder = tasks.reduce((m, t) => Math.max(m, t.sequenceOrder), 0) + 1;
  let nextOrder = baseOrder;
  const findOpenTask = (title: string) =>
    tasks.find((t) => t.status !== 'completed' && titlesSimilar(t.title, title));
  const newTask = (title: string, description: string, criteria: string[]): ProjectTask => ({
    id: `task-${crypto.randomUUID().slice(0, 8)}`,
    sequenceOrder: nextOrder++,
    title,
    description,
    dependsOn: [],
    requiredCapabilities: ['code'],
    interfaceContract: { objetivo: 'Concluir a tarefa mantendo o jogo funcionando.' },
    acceptanceCriteria:
      criteria.length > 0
        ? criteria.slice(0, 5)
        : ['A tarefa está concluída e o jogo continua funcionando.'],
    status: 'pending',
    assignedAgentId: null,
    attemptCount: 0,
    maxAttempts: 3,
    harnessFailureCount: 0,
    maxHarnessFailures: 2,
    lastFailureSource: 'none',
    requireStrategyChange: false,
    qualityRetryUsed: false,
    lastQualityError: null,
  });
  for (const a of actions.slice(0, 3)) {
    if (a.type === 'add' && typeof a.title === 'string' && a.title.trim()) {
      const title = a.title.trim();
      if (tasks.some((t) => titlesSimilar(t.title, title))) continue; // já existe
      const criteria = (Array.isArray(a.acceptance_criteria) ? a.acceptance_criteria : [])
        .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        .map((c) => c.trim());
      const description =
        (typeof a.description === 'string' && a.description.trim()) || title;
      tasks.push(newTask(title, description.slice(0, 600), criteria));
      applied.push(`adicionei "${title}"`);
    } else if (a.type === 'remove' && typeof a.title === 'string' && a.title.trim()) {
      const target = findOpenTask(a.title.trim());
      if (!target) continue;
      tasks = tasks.filter((t) => t.id !== target.id);
      applied.push(`removi "${target.title}"`);
    } else if (
      a.type === 'merge' &&
      Array.isArray(a.titles) &&
      a.titles.length >= 2 &&
      typeof a.title === 'string' &&
      a.title.trim()
    ) {
      const first = findOpenTask(String(a.titles[0]));
      const second = findOpenTask(String(a.titles[1]));
      if (!first || !second || first.id === second.id) continue;
      const criteria = (
        Array.isArray(a.acceptance_criteria) && a.acceptance_criteria.length > 0
          ? a.acceptance_criteria
          : [...first.acceptanceCriteria, ...second.acceptanceCriteria]
      )
        .filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
        .map((c) => c.trim())
        .slice(0, 5);
      const description =
        (typeof a.description === 'string' && a.description.trim()) ||
        `${first.description} ${second.description}`;
      const merged = newTask(a.title.trim(), description.slice(0, 600), criteria);
      tasks = tasks.filter((t) => t.id !== first.id && t.id !== second.id);
      tasks.push(merged);
      applied.push(`uni "${first.title}" e "${second.title}" em "${merged.title}"`);
    }
  }
  // Se a revisão criou tarefas num jogo dado como concluído, ele volta a
  // ficar ativo — senão o botão de turno fica desabilitado na tela.
  const status =
    state.status === 'completed' && tasks.some((t) => t.status !== 'completed')
      ? 'active'
      : state.status;
  return { state: { ...state, status, tasks }, applied };
}

const REVIEW_JSON_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['aprovado', 'ajustes'] },
    points: { type: 'array', items: { type: 'string' } },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string', enum: ['add', 'remove', 'merge'] },
          title: { type: 'string' },
          titles: { type: 'array', items: { type: 'string' } },
          description: { type: 'string' },
          acceptance_criteria: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
  required: ['verdict', 'points', 'actions'],
};

function pickReviewer(
  agents: AgentWithUsage[],
  plannerAgentId: string | null
): AgentWithUsage | null {
  const eligible = agents.filter((a) => {
    if (!a.isEnabled) return false;
    if (a.status === 'paused' || a.status === 'exhausted' || a.status === 'warning') return false;
    if (a.status === 'cooldown') return false;
    if (plannerAgentId && a.id === plannerAgentId) return false;
    return true;
  });
  if (eligible.length === 0) return null;
  eligible.sort((a, b) => a.usedTodayPct - b.usedTodayPct);
  return eligible[0] ?? null;
}

export async function POST(req: NextRequest) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }
  const projectId = typeof body.projectId === 'string' ? body.projectId : '';
  const plannerAgentId =
    typeof body.plannerAgentId === 'string' ? body.plannerAgentId : null;
  if (!projectId) {
    return NextResponse.json({ error: 'projectId é obrigatório.' }, { status: 400 });
  }

  let loaded;
  try {
    loaded = await loadProject(ctx.supabase, projectId);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao carregar o projeto.' },
      { status: 500 }
    );
  }
  if (!loaded) return NextResponse.json({ error: 'Projeto não encontrado.' }, { status: 404 });
  const state = loaded.state;
  if (state.tasks.length === 0) {
    return NextResponse.json({ ok: false, error: 'Nenhuma tarefa para revisar.' });
  }

  let agents: AgentWithUsage[];
  try {
    const [all, usedToday] = await Promise.all([
      listAgents(ctx.supabase),
      todayUsageByAgent(ctx.supabase, ctx.user.id),
    ]);
    agents = attachTodayUsage(all, usedToday);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao listar agentes.' },
      { status: 500 }
    );
  }
  // Disjuntor (Fase 1, item 3): antes de escolher, quem falhou 2x seguidas
  // nos últimos 60 min ganha cooldown de 30 min e sai desta seleção.
  agents = await applyCircuitBreaker(ctx.supabase, agents);
  const reviewer = pickReviewer(agents, plannerAgentId);
  if (!reviewer) {
    return NextResponse.json({ ok: false, error: 'Nenhum outro agente disponível para revisar.' });
  }

  let row;
  try {
    row = await getAgentWithKey(ctx.supabase, reviewer.id);
  } catch {
    row = null;
  }
  if (!row) return NextResponse.json({ ok: false, error: 'Agente revisor não encontrado.' });

  let apiKey: string;
  try {
    apiKey = decryptApiKey(row.apiKeyEnc);
  } catch (error) {
    if (error instanceof KeysSecretMissingError) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 503 });
    }
    return NextResponse.json({ ok: false, error: 'Não consegui ler a chave do revisor.' });
  }

  const plannerName =
    agents.find((a) => a.id === plannerAgentId)?.displayName ?? 'o planejador';
  const requestText =
    typeof body.request === 'string' && body.request.trim()
      ? body.request.trim()
      : state.promptOriginal;
  const pendingList =
    state.tasks
      .filter((t) => t.status !== 'completed')
      .map((t, i) => `${i + 1}. ${t.title} — ${t.description}`)
      .join('\n') || '(nenhuma tarefa pendente)';
  const doneList =
    state.tasks
      .filter((t) => t.status === 'completed')
      .map((t) => `- ${t.title}`)
      .join('\n') || '(nenhuma concluída)';
  const config: AgentConfig = {
    id: row.id,
    displayName: row.displayName,
    providerKind: row.providerKind,
    baseUrl: row.baseUrl,
    modelName: row.modelName,
    apiKey,
  };
  const system =
    'Você é um revisor crítico de uma equipe multi-IA que constrói jogos HTML5. Outro agente acabou de planejar o jogo abaixo. Seu trabalho é CORRIGIR o plano, não só comentar: cada problema vira uma ação concreta, aplicada na hora. Tarefa duplicada (mesmo assunto, mesmo com outro nome) → merge (une as duas numa só) ou remove (tira a cópia). Falta algo que o pedido pedia → add (título curto, descrição em 1 frase, até 3 critérios verificáveis no navegador). Tarefa grande demais → remove + add com a versão certa (não há ação de editar; recrie). Plano bom → verdict aprovado e actions []. Responda apenas com JSON válido no formato {"verdict": "aprovado" ou "ajustes", "points": ["até 3 frases curtas em pt-BR explicando cada ação"], "actions": [{"type": "add" ou "remove" ou "merge", "title": "...", "titles": ["A", "B"], "description": "...", "acceptance_criteria": ["..."]}]}. Regras: nunca faça perguntas à usuária; nunca diga para pedir ajuste no Pedidos; nunca peça confirmação — as ações são aplicadas automaticamente. Máximo 3 ações.';
  const userPrompt = `Pedido: ${requestText}\n\nPlano de ${plannerName} (tarefas pendentes — é isto que você revisa):\n${pendingList}\n\nJá concluídas (não mexer):\n${doneList}`;

  let result;
  try {
    result = await invoke(config, {
      system,
      messages: [{ role: 'user', content: userPrompt }],
      maxOutputTokens: 1536,
      lowThinking: true,
      jsonSchema: REVIEW_JSON_SCHEMA,
    });
  } catch (error) {
    const code = errorCodeOf(error);
    const providerDetail =
      error instanceof Error && error.message ? error.message.slice(0, 500) : '';
    await recordUsageEvent(ctx.supabase, {
      ownerId: ctx.user.id,
      agentId: row.id,
      agentName: row.displayName,
      providerKind: row.providerKind,
      modelName: row.modelName,
      projectId,
      kind: 'revisao',
      inputTokens: 0,
      outputTokens: 0,
      costUsd: null,
      ok: false,
      errorCode: code,
      errorDetail: providerDetail,
    });
    return NextResponse.json({ ok: false, error: translateErrorCode(code) }, { status: 502 });
  }
  await recordUsageEvent(ctx.supabase, {
    ownerId: ctx.user.id,
    agentId: row.id,
    agentName: row.displayName,
    providerKind: row.providerKind,
    modelName: row.modelName,
    projectId,
    kind: 'revisao',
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

  let verdict = 'ajustes';
  let points: string[] = [];
  let actions: ReviewAction[] = [];
  try {
    const parsed = extractJson(result.text) as { verdict?: unknown; points?: unknown; actions?: unknown };
    if (parsed.verdict === 'aprovado' || parsed.verdict === 'ajustes') verdict = parsed.verdict;
    if (Array.isArray(parsed.points)) {
      points = parsed.points
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p) => p.trim())
        .slice(0, 3);
    }
    if (Array.isArray(parsed.actions)) {
      actions = (parsed.actions as unknown[]).filter(isReviewAction).slice(0, 3);
    }
  } catch {
    points = [result.text.trim().slice(0, 400)];
  }
  // Uma revisão sem pontos úteis não é um "ajuste": vira aprovação, em vez
  // de postar um marcador vazio na Equipe.
  if (points.filter((p) => p.trim().length > 0).length === 0) {
    verdict = 'aprovado';
    points = [];
  }

  // A revisão AGE: aplica as ações no plano (adicionar, remover, unir)
  // e só depois conta na Equipe o que mudou. Nunca pergunta nada.
  // Veredito "aprovado" com ações é contradição do modelo — as ações
  // mandam, não o rótulo.
  let applied: string[] = [];
  if (actions.length > 0) {
    const appliedRes = await runOnProject(projectId, async (current) => {
      const { state, applied: done } = applyReviewActions(current, actions);
      return NextResponse.json({ state, applied: done });
    });
    if (appliedRes.ok) {
      try {
        const appliedData = (await appliedRes.clone().json()) as { applied?: string[] };
        applied = appliedData.applied ?? [];
      } catch {
        /* a revisão já foi aplicada; o resumo segue sem a lista */
      }
    }
  }
  const content =
    applied.length > 0
      ? `Revisei o plano do ${plannerName} e apliquei ${applied.length} ${applied.length === 1 ? 'ajuste' : 'ajustes'}: ${applied.join('; ')}.${points.length > 0 ? ` ${points.join(' ')}` : ''}`
      : verdict === 'aprovado'
        ? `Revisei o plano do ${plannerName} e está aprovado.${points.length > 0 ? ` ${points.join(' ')}` : ' As tarefas cobrem o pedido.'}`
        : `Revisei o plano do ${plannerName}: ${points.length > 0 ? points.join(' ') : 'sem pontos.'}`;
  try {
    await insertProjectMessage(ctx.supabase, ctx.user.id, projectId, 'equipe', {
      authorType: 'agent',
      agentId: row.id,
      authorName: row.displayName,
      content,
      meta: { tag: 'revisao' },
    });
  } catch (error) {
    console.error('[review] falha ao gravar revisão:', error instanceof Error ? error.message : error);
    return NextResponse.json({ ok: false, error: 'Não consegui gravar a revisão.' }, { status: 500 });
  }
  return NextResponse.json({ ok: true, reviewerName: row.displayName, verdict, applied: applied.length });
}
