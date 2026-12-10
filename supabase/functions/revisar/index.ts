/**
 * Edge Function `revisar` — equivalente ao POST /api/review (Vercel).
 *
 * Rodada de revisão (debate, briefing seção 7 — v1: revisão do plano).
 * Depois que o planejador cria as tarefas, OUTRO agente revisa o plano e
 * posta riscos/perguntas na Equipe. É consultiva: não muda as tarefas.
 *
 * Chamada pelo cliente após um plano bem-sucedido (fire-and-forget).
 * Falha silenciosa: o plano continua valendo. O cliente mantém o limite
 * de 7s nessa chamada — a revisão é um extra, não pode travar a tela.
 */
import { getEdgeUser } from '../_shared/auth.ts';
import { handleOptions, json, jsonError } from '../_shared/http.ts';
import { loadProject } from '../_shared/projects.ts';
import {
  attachTodayUsage,
  computeCostUsd,
  getAgentWithKey,
  listAgents,
  recordUsageEvent,
  todayUsageByAgent,
  type AgentWithUsage,
} from '../_shared/agents.ts';
import { decryptApiKey, KeysSecretMissingError } from '../_shared/keys.ts';
import {
  errorCodeOf,
  invoke,
  translateErrorCode,
  type AgentConfig,
} from '../_shared/adapters.ts';
import { extractJson } from '../_shared/planner.ts';
import { insertProjectMessage } from '../_shared/chat-project.ts';

const REVIEW_JSON_SCHEMA = {
  type: 'object',
  properties: {
    verdict: { type: 'string', enum: ['aprovado', 'ajustes'] },
    points: { type: 'array', items: { type: 'string' } },
  },
  required: ['verdict', 'points'],
};

function pickReviewer(
  agents: AgentWithUsage[],
  plannerAgentId: string | null,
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

Deno.serve(async (req) => {
  const opt = handleOptions(req);
  if (opt) return opt;
  if (req.method !== 'POST') return jsonError('Método não permitido.', 405);

  const ctx = await getEdgeUser(req);
  if (!ctx) return jsonError('Faça login para continuar.', 401);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonError('Corpo da requisição inválido.', 400);
  }
  const projectId = typeof body.projectId === 'string' ? body.projectId : '';
  const plannerAgentId =
    typeof body.plannerAgentId === 'string' ? body.plannerAgentId : null;
  if (!projectId) return jsonError('projectId é obrigatório.', 400);

  let loaded;
  try {
    loaded = await loadProject(ctx.supabase, projectId);
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : 'Erro ao carregar o projeto.',
      500,
    );
  }
  if (!loaded) return jsonError('Projeto não encontrado.', 404);
  const state = loaded.state;
  if (state.tasks.length === 0) {
    return json({ ok: false, error: 'Nenhuma tarefa para revisar.' });
  }

  let agents: AgentWithUsage[];
  try {
    const [all, usedToday] = await Promise.all([
      listAgents(ctx.supabase),
      todayUsageByAgent(ctx.supabase, ctx.user.id),
    ]);
    agents = attachTodayUsage(all, usedToday);
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : 'Erro ao listar agentes.',
      500,
    );
  }
  const reviewer = pickReviewer(agents, plannerAgentId);
  if (!reviewer) {
    return json({ ok: false, error: 'Nenhum outro agente disponível para revisar.' });
  }

  let row;
  try {
    row = await getAgentWithKey(ctx.supabase, reviewer.id);
  } catch {
    row = null;
  }
  if (!row) return json({ ok: false, error: 'Agente revisor não encontrado.' });

  let apiKey: string;
  try {
    apiKey = await decryptApiKey(row.apiKeyEnc);
  } catch (error) {
    if (error instanceof KeysSecretMissingError) {
      return json({ ok: false, error: error.message }, 503);
    }
    return json({ ok: false, error: 'Não consegui ler a chave do revisor.' });
  }

  const plannerName =
    agents.find((a) => a.id === plannerAgentId)?.displayName ?? 'o planejador';
  const taskList = state.tasks
    .map((t, i) => `${i + 1}. ${t.title} — ${t.description}`)
    .join('\n');
  const config: AgentConfig = {
    id: row.id,
    displayName: row.displayName,
    providerKind: row.providerKind,
    baseUrl: row.baseUrl,
    modelName: row.modelName,
    apiKey,
  };
  const system =
    'Você é um revisor crítico de uma equipe multi-IA que constrói jogos HTML5. Outro agente acabou de planejar o jogo abaixo. Seja objetivo e direto: o plano tem buracos? Alguma tarefa grande demais, fora de ordem, ou faltando algo que o pedido pedia? Responda apenas com JSON válido no formato {"verdict": "aprovado" ou "ajustes", "points": ["até 3 frases curtas em pt-BR"]}. Se o plano está bom, verdict aprovado e points pode trazer 1 elogio curto.';
  const userPrompt = `Pedido original: ${state.promptOriginal}\n\nPlano de ${plannerName}:\n${taskList}`;

  let result;
  try {
    result = await invoke(config, {
      system,
      messages: [{ role: 'user', content: userPrompt }],
      maxOutputTokens: 768,
      lowThinking: true,
      jsonSchema: REVIEW_JSON_SCHEMA,
    });
  } catch (error) {
    const code = errorCodeOf(error);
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
    });
    return json({ ok: false, error: translateErrorCode(code) }, 502);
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
      row.priceOutPer1m,
    ),
    ok: true,
  });

  let verdict = 'ajustes';
  let points: string[] = [];
  try {
    const parsed = extractJson(result.text) as { verdict?: unknown; points?: unknown };
    if (parsed.verdict === 'aprovado' || parsed.verdict === 'ajustes') verdict = parsed.verdict;
    if (Array.isArray(parsed.points)) {
      points = parsed.points
        .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
        .map((p) => p.trim())
        .slice(0, 3);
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

  const content =
    verdict === 'aprovado'
      ? `Revisei o plano do ${plannerName} e está aprovado.${points.length > 0 ? ` ${points.join(' ')}` : ' As tarefas cobrem o pedido.'}`
      : `Revisei o plano do ${plannerName} e vejo ${points.length} ponto(s) para ajustar:\n${points.map((p) => `• ${p}`).join('\n')}\nSe quiser aplicar, peça o ajuste no Pedidos.`;
  try {
    await insertProjectMessage(ctx.supabase, ctx.user.id, projectId, 'equipe', {
      authorType: 'agent',
      agentId: row.id,
      authorName: row.displayName,
      content,
      meta: { tag: 'revisao' },
    });
  } catch (error) {
    console.error('[revisar] falha ao gravar revisão:', error instanceof Error ? error.message : error);
    return json({ ok: false, error: 'Não consegui gravar a revisão.' }, 500);
  }
  return json({ ok: true, reviewerName: row.displayName, verdict });
});
