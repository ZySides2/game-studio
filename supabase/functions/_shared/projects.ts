/**
 * Acesso à tabela `studio_projects` — versão Edge Functions.
 *
 * Só o que as funções de IA precisam: carregar e salvar o estado do jogo
 * com controle de versão otimista. A listagem/criação/exclusão de jogos
 * continua nas rotas da Vercel (`src/lib/projects/store.ts`).
 *
 * `runOnProjectEdge` é o equivalente de `runOnProject` sem `NextResponse`:
 * a operação devolve um objeto simples — `{ ok: true, state, ...dados }`
 * para gravar o estado, ou `{ ok: false, error, status }` para devolver
 * o erro sem tocar no banco.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import type { StudioProjectState } from './types.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidProjectId(id: string): boolean {
  return UUID_RE.test(id);
}

function progressOf(state: StudioProjectState) {
  return {
    progress_done: state.tasks.filter((t) => t.status === 'completed').length,
    progress_total: state.tasks.length,
  };
}

export async function loadProject(
  supabase: SupabaseClient,
  id: string,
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
  supabase: SupabaseClient,
  id: string,
  state: StudioProjectState,
  expectedVersion: number,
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

export type ProjectOperationResult =
  | { ok: true; state: StudioProjectState; [key: string]: unknown }
  | { ok: false; error: string; status?: number };

/**
 * Carrega o projeto do banco (nunca do navegador), roda a operação e salva
 * o resultado. A operação devolve `{ state, ... }` quando o estado mudou
 * (ou mesmo quando não mudou — o save só atualiza a versão) ou
 * `{ ok: false, error, status }` quando falhou sem tocar no banco.
 */
export async function runOnProjectEdge(
  supabase: SupabaseClient,
  projectId: string,
  operation: (state: StudioProjectState) => Promise<ProjectOperationResult>,
): Promise<
  | ({ ok: true; version: number } & Record<string, unknown>)
  | { ok: false; error: string; status: number }
> {
  if (!isValidProjectId(projectId)) {
    return { ok: false, error: 'Projeto inválido.', status: 400 };
  }
  try {
    const loaded = await loadProject(supabase, projectId);
    if (!loaded) {
      return { ok: false, error: 'Projeto não encontrado.', status: 404 };
    }
    const res = await operation(loaded.state);
    if (!res.ok) {
      return { ok: false, error: res.error, status: res.status ?? 502 };
    }
    const saved = await saveProject(supabase, projectId, res.state, loaded.version);
    if (!saved.ok) {
      return {
        ok: false,
        error: 'O projeto mudou em outra aba. Recarregando o estado salvo.',
        status: 409,
      };
    }
    const { state, ok: _opOk, ...rest } = res;
    return { ok: true, state, version: saved.version, ...rest };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Erro ao acessar o banco.',
      status: 500,
    };
  }
}
