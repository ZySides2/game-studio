/**
 * Edge Function `planejar` — equivalente ao POST /api/pedidos (Vercel).
 *
 * Pedido da usuária → planejador (failover entre agentes) → tarefas no DAG
 * + resumo nos chats de Pedidos e Equipe. O GET de /api/pedidos continua
 * na Vercel (só lê o histórico, não chama modelo).
 *
 * Teto de 150s por chamada (plano grátis do Supabase): o planejador usa
 * ~140s de orçamento, com tentativas intermediárias de até 60s — na
 * Vercel eram 9s/4s por causa dos 10s do plano grátis.
 */
import { getEdgeUser } from '../_shared/auth.ts';
import { handleOptions, json, jsonError } from '../_shared/http.ts';
import { insertProjectMessage } from '../_shared/chat-project.ts';
import { runPlannerFlow } from '../_shared/planner.ts';

const MAX_CONTENT_LENGTH = 2000;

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
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  if (!content) return jsonError('Escreva o pedido primeiro.', 400);
  if (content.length > MAX_CONTENT_LENGTH) {
    return jsonError(`Pedido muito longo (máximo de ${MAX_CONTENT_LENGTH} caracteres).`, 400);
  }

  try {
    await insertProjectMessage(ctx.supabase, ctx.user.id, projectId, 'pedidos', {
      authorType: 'user',
      authorName: 'Você',
      content,
    });
  } catch (error) {
    return jsonError(
      error instanceof Error ? error.message : 'Erro ao gravar o pedido.',
      500,
    );
  }

  const planned = await runPlannerFlow(ctx, projectId, content);
  if (!planned.ok) {
    try {
      await insertProjectMessage(ctx.supabase, ctx.user.id, projectId, 'pedidos', {
        authorType: 'system',
        authorName: 'Sistema',
        content: `Não consegui planejar este pedido: ${planned.error ?? 'erro no planejador'}`,
      });
    } catch {
      /* o erro principal já vai na resposta */
    }
    return json({ ok: false, error: planned.error }, planned.status ?? 502);
  }
  return json({
    ok: true,
    tasks: planned.tasks,
    summary: planned.summary,
    agentName: planned.agentName,
    agentId: planned.agentId ?? null,
    action: planned.action ?? null,
    pendingCount: planned.pendingCount ?? 0,
  });
});
