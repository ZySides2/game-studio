import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { listAgents } from '@/lib/agents/store';
import {
  insertProjectMessage,
  listProjectMessages,
} from '@/lib/chat/project';
import { runPlannerFlow } from '@/lib/live/planner';

/**
 * Pedidos por jogo (Fase 4): mensagem da usuária = pedido.
 * POST grava o pedido, roda o planejador e resume o plano no chat.
 * GET lista o histórico do canal `pedidos`.
 */
export const maxDuration = 10;

const MAX_CONTENT_LENGTH = 2000;

function projectIdFrom(req: NextRequest, body?: Record<string, unknown>): string | null {
  const fromQuery = req.nextUrl.searchParams.get('projectId');
  if (fromQuery) return fromQuery;
  const fromBody = body?.projectId;
  return typeof fromBody === 'string' ? fromBody : null;
}

export async function GET(req: NextRequest) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  const projectId = projectIdFrom(req);
  if (!projectId) {
    return NextResponse.json({ error: 'projectId é obrigatório.' }, { status: 400 });
  }
  try {
    const agents = await listAgents(ctx.supabase);
    const providerByAgent = new Map(agents.map((a) => [a.id, a.providerKind] as [string, string]));
    const messages = await listProjectMessages(
      ctx.supabase,
      ctx.user.id,
      projectId,
      'pedidos',
      100,
      providerByAgent
    );
    return NextResponse.json({ messages });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao carregar os pedidos.' },
      { status: 500 }
    );
  }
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
  const projectId = projectIdFrom(req, body);
  if (!projectId) {
    return NextResponse.json({ error: 'projectId é obrigatório.' }, { status: 400 });
  }
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  if (!content) {
    return NextResponse.json({ error: 'Escreva o pedido primeiro.' }, { status: 400 });
  }
  if (content.length > MAX_CONTENT_LENGTH) {
    return NextResponse.json(
      { error: `Pedido muito longo (máximo de ${MAX_CONTENT_LENGTH} caracteres).` },
      { status: 400 }
    );
  }

  try {
    await insertProjectMessage(ctx.supabase, ctx.user.id, projectId, 'pedidos', {
      authorType: 'user',
      authorName: 'Você',
      content,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao gravar o pedido.' },
      { status: 500 }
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
    return NextResponse.json({ ok: false, error: planned.error }, { status: planned.status ?? 502 });
  }
  return NextResponse.json({
    ok: true,
    tasks: planned.tasks,
    summary: planned.summary,
    agentName: planned.agentName,
    agentId: planned.agentId ?? null,
    action: planned.action ?? null,
    pendingCount: planned.pendingCount ?? 0,
  });
}
