import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { runPlannerFlow } from '@/lib/live/planner';

/**
 * POST /api/plan — planejador da Fase 4: pedido → tarefas no DAG.
 * Plano Hobby da Vercel: maxDuration 10; o plano é uma só chamada curta.
 */
export const maxDuration = 10;

export async function POST(req: NextRequest) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });

  let body: { projectId?: string; request?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }
  if (typeof body.projectId !== 'string' || !body.projectId) {
    return NextResponse.json({ error: 'projectId é obrigatório.' }, { status: 400 });
  }
  if (typeof body.request !== 'string' || !body.request.trim()) {
    return NextResponse.json({ error: 'Escreva o pedido primeiro.' }, { status: 400 });
  }

  const result = await runPlannerFlow(ctx, body.projectId, body.request);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status ?? 502 });
  }
  return NextResponse.json({
    ok: true,
    tasks: result.tasks,
    summary: result.summary,
    agentName: result.agentName,
    action: result.action ?? null,
    pendingCount: result.pendingCount ?? 0,
  });
}
