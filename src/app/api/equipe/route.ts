import { NextRequest, NextResponse } from 'next/server';
import { guardApi, getUserClient } from '@/lib/auth/server';
import { listAgents } from '@/lib/agents/store';
import {
  insertProjectMessage,
  listProjectMessages,
  type EquipeTag,
} from '@/lib/chat/project';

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

const MAX_SYSTEM_CONTENT = 500;

/**
 * POST /api/equipe — mensagem de sistema na Equipe (só o cliente usa, para
 * a pausa da continuação automática após 8 turnos). Corpo:
 * `{ projectId, content }`. Conteúdo validado (não-vazio, máx. 500
 * caracteres); nada além disso é exposto. Tag 'sistema' (neutra).
 */
export async function POST(req: NextRequest) {
  const denied = await guardApi();
  if (denied) return denied;
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });

  let body: { projectId?: string; content?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }
  const projectId = typeof body.projectId === 'string' ? body.projectId.trim() : '';
  if (!projectId) {
    return NextResponse.json({ error: 'projectId é obrigatório.' }, { status: 400 });
  }
  const content = typeof body.content === 'string' ? body.content.trim() : '';
  if (!content || content.length > MAX_SYSTEM_CONTENT) {
    return NextResponse.json(
      { error: `content inválido (texto não-vazio, máx. ${MAX_SYSTEM_CONTENT} caracteres).` },
      { status: 400 }
    );
  }
  try {
    const message = await insertProjectMessage(
      ctx.supabase,
      ctx.user.id,
      projectId,
      'equipe',
      {
        authorType: 'system',
        agentId: null,
        authorName: 'Sistema',
        content,
        meta: { tag: 'sistema' as EquipeTag },
      }
    );
    return NextResponse.json({ message });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao gravar a mensagem.' },
      { status: 500 }
    );
  }
}
