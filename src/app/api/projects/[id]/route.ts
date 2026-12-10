import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { deleteProject, isValidProjectId, loadProject } from '@/lib/projects/store';

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: 'Projeto inválido.' }, { status: 400 });
  }
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  try {
    const loaded = await loadProject(ctx.supabase, id);
    if (!loaded) return NextResponse.json({ error: 'Projeto não encontrado.' }, { status: 404 });
    return NextResponse.json(loaded);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao carregar projeto.' },
      { status: 500 }
    );
  }
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  if (!isValidProjectId(id)) {
    return NextResponse.json({ error: 'Projeto inválido.' }, { status: 400 });
  }
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  try {
    await deleteProject(ctx.supabase, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao apagar projeto.' },
      { status: 500 }
    );
  }
}
