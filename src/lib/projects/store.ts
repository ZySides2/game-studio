import { NextResponse } from 'next/server';
import { createEmptyProjectState, createInitialDemoState } from '@/lib/demo-seed';
import { getUserClient } from '@/lib/auth/server';
import type { StudioProjectState } from '@/lib/types';

type UserClient = NonNullable<Awaited<ReturnType<typeof getUserClient>>>['supabase'];

export interface AgentDotInfo {
  id: string;
  displayName: string;
  provider: string;
}

export interface ProjectSummary {
  id: string;
  title: string;
  prompt: string;
  status: string;
  progressDone: number;
  progressTotal: number;
  updatedAt: string;
  coverDataUrl: string | null;
  agents: AgentDotInfo[];
}

interface SummaryRow {
  id: string;
  title: string;
  prompt: string;
  status: string;
  progress_done: number;
  progress_total: number;
  updated_at: string;
  cover_data_url?: string | null;
  state?: StudioProjectState | null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidProjectId(id: string): boolean {
  return UUID_RE.test(id);
}

function toSummary(r: SummaryRow): ProjectSummary {
  const agents = (r.state?.agents ?? [])
    .filter((a) => a.tokensUsed > 0)
    .map((a) => ({ id: a.id, displayName: a.displayName, provider: a.provider }));
  // O progresso é DERIVADO do estado (state.tasks), não das colunas:
  // as colunas progress_done/progress_total só mudam no saveProject —
  // uma edição direta do estado no banco (ex.: a reabertura da tarefa
  // 13, 11/12/2026) deixava a home em 13/14 com o jogo em 12/14. Sem
  // estado na linha (select antigo, sem migração 002), caem para as colunas.
  const progress = r.state
    ? progressOf(r.state)
    : { progress_done: r.progress_done, progress_total: r.progress_total };
  return {
    id: r.id,
    title: r.title,
    prompt: r.prompt,
    status: r.status,
    progressDone: progress.progress_done,
    progressTotal: progress.progress_total,
    updatedAt: r.updated_at,
    coverDataUrl: r.cover_data_url ?? null,
    agents,
  };
}

function progressOf(state: StudioProjectState) {
  return {
    progress_done: state.tasks.filter((t) => t.status === 'completed').length,
    progress_total: state.tasks.length,
  };
}

export async function listProjects(supabase: UserClient): Promise<ProjectSummary[]> {
  try {
    const { data, error } = await supabase
      .from('studio_projects')
      .select(
        'id,title,prompt,status,progress_done,progress_total,updated_at,cover_data_url,state'
      )
      .order('updated_at', { ascending: false });
    if (error) throw error;
    return ((data ?? []) as SummaryRow[]).map(toSummary);
  } catch {
    // A coluna cover_data_url só existe depois da migração 002: sem ela,
    // volta ao select antigo para a biblioteca não quebrar antes do SQL rodar.
    const { data, error } = await supabase
      .from('studio_projects')
      .select('id,title,prompt,status,progress_done,progress_total,updated_at')
      .order('updated_at', { ascending: false });
    if (error) throw new Error(error.message);
    return ((data ?? []) as SummaryRow[]).map(toSummary);
  }
}

export async function createProject(
  supabase: UserClient,
  ownerId: string,
  title: string,
  prompt: string,
  example = true
): Promise<string> {
  const id = crypto.randomUUID();
  const state: StudioProjectState = example
    ? { ...createInitialDemoState(), id, name: title, promptOriginal: prompt }
    : { ...createEmptyProjectState(), id, name: title, promptOriginal: prompt };
  const { error } = await supabase.from('studio_projects').insert({
    id,
    owner_id: ownerId,
    title,
    prompt,
    status: state.status,
    ...progressOf(state),
    state,
    version: 1,
  });
  if (error) throw new Error(error.message);
  return id;
}

export async function loadProject(
  supabase: UserClient,
  id: string
): Promise<{ state: StudioProjectState; version: number } | null> {
  const { data, error } = await supabase
    .from('studio_projects')
    .select('state,version')
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const row = data as { state: StudioProjectState; version: number };
  return { state: row.state, version: row.version };
}

/** Salva só se ninguém mudou o projeto desde que você leu (controle de versão otimista). */
export async function saveProject(
  supabase: UserClient,
  id: string,
  state: StudioProjectState,
  expectedVersion: number
): Promise<{ ok: true; version: number } | { ok: false }> {
  const nextVersion = expectedVersion + 1;
  const { data, error } = await supabase
    .from('studio_projects')
    .update({
      state,
      status: state.status,
      ...progressOf(state),
      version: nextVersion,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('version', expectedVersion)
    .select('version');
  if (error) throw new Error(error.message);
  if (!data || (data as unknown[]).length === 0) return { ok: false };
  return { ok: true, version: nextVersion };
}

export async function deleteProject(supabase: UserClient, id: string): Promise<void> {
  const { error } = await supabase.from('studio_projects').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

/**
 * Carrega o projeto do banco (nunca do navegador), roda a operação e salva o resultado.
 * A operação devolve uma NextResponse; se ela trouxer { state }, esse estado é gravado.
 */
export async function runOnProject(
  projectId: string,
  operation: (state: StudioProjectState) => Promise<NextResponse>
): Promise<NextResponse> {
  if (!isValidProjectId(projectId)) {
    return NextResponse.json({ error: 'Projeto inválido.' }, { status: 400 });
  }
  const ctx = await getUserClient();
  if (!ctx) {
    return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  }

  try {
    const loaded = await loadProject(ctx.supabase, projectId);
    if (!loaded) {
      return NextResponse.json({ error: 'Projeto não encontrado.' }, { status: 404 });
    }

    const res = await operation(loaded.state);
    if (!res.ok) return res;

    const data = (await res.json()) as { state?: StudioProjectState } & Record<string, unknown>;
    if (!data.state) return NextResponse.json(data);

    const saved = await saveProject(ctx.supabase, projectId, data.state, loaded.version);
    if (!saved.ok) {
      return NextResponse.json(
        { error: 'O projeto mudou em outra aba. Recarregando o estado salvo.', conflict: true },
        { status: 409 }
      );
    }
    return NextResponse.json({ ...data, version: saved.version });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao acessar o banco.' },
      { status: 500 }
    );
  }
}
