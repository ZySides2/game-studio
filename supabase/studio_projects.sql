-- Projetos salvos do estúdio (um registro por projeto, com o estado completo em JSON).
-- Rode UMA vez no SQL Editor do Supabase. Pode rodar de novo sem problema.

create table if not exists public.studio_projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  prompt text not null default '',
  status text not null default 'active',
  progress_done integer not null default 0,
  progress_total integer not null default 0,
  state jsonb not null,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists studio_projects_owner_updated_idx
  on public.studio_projects (owner_id, updated_at desc);

alter table public.studio_projects enable row level security;

drop policy if exists "studio_projects_select_own" on public.studio_projects;
create policy "studio_projects_select_own" on public.studio_projects
  for select to authenticated using (owner_id = (select auth.uid()));

drop policy if exists "studio_projects_insert_own" on public.studio_projects;
create policy "studio_projects_insert_own" on public.studio_projects
  for insert to authenticated with check (owner_id = (select auth.uid()));

drop policy if exists "studio_projects_update_own" on public.studio_projects;
create policy "studio_projects_update_own" on public.studio_projects
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));

drop policy if exists "studio_projects_delete_own" on public.studio_projects;
create policy "studio_projects_delete_own" on public.studio_projects
  for delete to authenticated using (owner_id = (select auth.uid()));

-- Permissão de acesso à tabela para usuários logados (sem isso o Postgres
-- devolve "permission denied for table studio_projects" antes mesmo do RLS).
-- As políticas acima continuam valendo: cada um só vê os próprios projetos.
grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.studio_projects to authenticated;
