/**
 * Edge Function `turno` — equivalente ao ramo live de POST /api/turn (Vercel).
 *
 * Executa 1 turno live com os agentes de `ai_agents` (checkpoint v2,
 * tarefa em `validating` para o harness do navegador aprovar). O teto de
 * 150s por chamada dá tempo de sobra para o modelo escrever o checkpoint
 * inteiro — na Vercel o turno morria aos 10s.
 *
 * Só o modo live vem para cá: o modo demo (Pong determinístico) e as
 * simulações (`simulate_429`, `simulate_85_handoff`) continuam na rota da
 * Vercel, que não chama modelo. Sem `projectId` também fica na Vercel.
 */
import { getEdgeUser } from '../_shared/auth.ts';
import { handleOptions, json, jsonError } from '../_shared/http.ts';
import {
  attachTodayUsage,
  listAgents,
  todayUsageByAgent,
} from '../_shared/agents.ts';
import { runOnProjectEdge } from '../_shared/projects.ts';
import { insertProjectMessage, type EquipeTag } from '../_shared/chat-project.ts';
import { runLiveTurn } from '../_shared/turn.ts';
import { listProjectAssets } from '../_shared/assets.ts';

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
  if (!projectId) return jsonError('projectId é obrigatório.', 400);
  const action = typeof body.action === 'string' ? body.action : 'run_next_turn';
  if (action !== 'run_next_turn') {
    return jsonError(
      'A simulação só existe no modo demo. No modo live, os erros 429 acontecem de verdade — use a rota da Vercel para simular.',
      400,
    );
  }
  const mode = Deno.env.get('STUDIO_RUNTIME_MODE');
  if (mode && mode !== 'live') {
    return jsonError(
      'A função de turno no Supabase só roda em modo live. O modo demo continua na rota da Vercel.',
      400,
    );
  }

  let agents;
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
  if (agents.length === 0) {
    return jsonError(
      'Nenhum agente cadastrado. Cadastre sua primeira API na aba APIs e teste a chave antes de rodar o turno.',
      400,
    );
  }

  const res = await runOnProjectEdge(ctx.supabase, projectId, async (state) => {
    const assets = await listProjectAssets(ctx.supabase, projectId);
    const result = await runLiveTurn({
      supabase: ctx.supabase,
      ownerId: ctx.user.id,
      state,
      agents,
      auto: body.auto === true,
      assets,
    });
    return { ok: true as const, ...result };
  });
  if (!res.ok) return jsonError(res.error, res.status);

  // Mensagens da Equipe / Pedidos só depois do estado salvo.
  try {
    const equipe = (res.equipe ?? []) as {
      agentId: string | null;
      authorName: string;
      content: string;
      tag: EquipeTag;
    }[];
    const pedidos = (res.pedidos ?? null) as string | null;
    for (const m of equipe) {
      await insertProjectMessage(ctx.supabase, ctx.user.id, projectId, 'equipe', {
        authorType: m.agentId ? 'agent' : 'system',
        agentId: m.agentId,
        authorName: m.authorName,
        content: m.content,
        meta: { tag: m.tag },
      });
    }
    if (pedidos) {
      await insertProjectMessage(ctx.supabase, ctx.user.id, projectId, 'pedidos', {
        authorType: 'system',
        authorName: 'Sistema',
        content: pedidos,
      });
    }
  } catch (error) {
    console.error(
      '[turno] falha ao gravar mensagens da equipe:',
      error instanceof Error ? error.message : error,
    );
  }
  // Fase 1, item 5: o Retry-After real vai no header também — o cliente
  // lê o header no caminho !res.ok e o corpo no caminho ok.
  const retryAfter = (
    res.retryable as { retryAfterSeconds?: number } | null | undefined
  )?.retryAfterSeconds;
  return json(
    {
      state: res.state,
      message: res.message,
      equipe: res.equipe,
      pedidos: res.pedidos,
      version: res.version,
      retryable: res.retryable ?? null,
      continueWithSuccessor: (res.continueWithSuccessor as boolean | undefined) ?? false,
      qualityRetry: (res.qualityRetry as boolean | undefined) ?? false,
    },
    200,
    retryAfter ? { 'retry-after': String(retryAfter) } : {}
  );
});
