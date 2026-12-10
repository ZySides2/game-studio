import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { listAgents } from '@/lib/agents/store';
import { listProjectMessages } from '@/lib/chat/project';

/**
 * Equipe por jogo (Fase 4): somente leitura. As mensagens são geradas pelo
 * sistema a partir dos turnos e dos relatórios do harness (custo zero).
 * GET /api/equipe?projectId=...
 */
export async function GET(req: NextRequest) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  const projectId = req.nextUrl.searchParams.get('projectId');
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
      'equipe',
      100,
      providerByAgent
    );
    return NextResponse.json({ messages });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao carregar a equipe.' },
      { status: 500 }
    );
  }
}
