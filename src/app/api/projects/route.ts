import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { createProject, listProjects } from '@/lib/projects/store';

export async function GET() {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  try {
    return NextResponse.json({ projects: await listProjects(ctx.supabase) });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao listar projetos.' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });

  let body: { title?: unknown; prompt?: unknown; example?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }

  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  const example = body.example !== false;
  if (!title || title.length > 80) {
    return NextResponse.json(
      { error: 'Dê um nome ao projeto (até 80 caracteres).' },
      { status: 400 }
    );
  }
  if (prompt.length > 2000) {
    return NextResponse.json({ error: 'O pedido passou de 2000 caracteres.' }, { status: 400 });
  }

  try {
    const id = await createProject(ctx.supabase, ctx.user.id, title, prompt, example);
    return NextResponse.json({ id });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao criar projeto.' },
      { status: 500 }
    );
  }
}
