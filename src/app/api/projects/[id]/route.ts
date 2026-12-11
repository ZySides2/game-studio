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
    // Índice de arquivos do jogo (o mapa compartilhado — gerenciador de
    // arquivos da aba Arquivos). Defensivo: sem a migração 005 aplicada,
    // devolve a lista vazia e a tela gera o mapa do conteúdo.
    let fileIndex: Array<{ path: string; summary: string; symbols: string[]; dependencies: string[] }> = [];
    try {
      const { data, error } = await ctx.supabase
        .from('project_file_index')
        .select('path,summary,symbols,dependencies')
        .eq('project_id', id)
        .order('path');
      if (!error && Array.isArray(data)) {
        fileIndex = (data as Array<Record<string, unknown>>)
          .filter((r) => typeof r.path === 'string')
          .map((r) => ({
            path: r.path as string,
            summary: typeof r.summary === 'string' ? r.summary : '',
            symbols: Array.isArray(r.symbols) ? (r.symbols as unknown[]).filter((x): x is string => typeof x === 'string') : [],
            dependencies: Array.isArray(r.dependencies) ? (r.dependencies as unknown[]).filter((x): x is string => typeof x === 'string') : [],
          }));
      }
    } catch {
      fileIndex = [];
    }
    return NextResponse.json({ ...loaded, fileIndex });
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
