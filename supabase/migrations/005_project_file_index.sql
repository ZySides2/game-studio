-- Índice de arquivos do jogo (o mapa compartilhado): uma linha por arquivo
-- do jogo, com o resumo do que ele faz, os símbolos principais e as
-- dependências. As IAs consultam o índice primeiro e só abrem os arquivos
-- que precisam (contexto enxuto, formato v3, 11/12/2026); a ZySide vê o
-- mesmo mapa no gerenciador de arquivos da aba Arquivos. O turno atualiza
-- o índice dos arquivos que ele altera (as entradas vêm no checkpoint e
-- o servidor gera as que faltarem) — o índice nunca fica desatualizado.
--
-- Pode rodar de novo sem problema.

create table if not exists public.project_file_index (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references public.studio_projects(id) on delete cascade,
  path text not null,
  summary text not null default '',
  symbols text[] not null default '{}',
  dependencies text[] not null default '{}',
  updated_at timestamptz not null default now(),
  unique (project_id, path)
);

create index if not exists project_file_index_project_idx
  on public.project_file_index (project_id, path);

alter table public.project_file_index enable row level security;

drop policy if exists "project_file_index_select_own" on public.project_file_index;
create policy "project_file_index_select_own" on public.project_file_index
  for select to authenticated using (owner_id = (select auth.uid()));
drop policy if exists "project_file_index_insert_own" on public.project_file_index;
create policy "project_file_index_insert_own" on public.project_file_index
  for insert to authenticated with check (owner_id = (select auth.uid()));
drop policy if exists "project_file_index_update_own" on public.project_file_index;
create policy "project_file_index_update_own" on public.project_file_index
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
drop policy if exists "project_file_index_delete_own" on public.project_file_index;
create policy "project_file_index_delete_own" on public.project_file_index
  for delete to authenticated using (owner_id = (select auth.uid()));

grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.project_file_index to authenticated;
