-- Assets de projeto (spritesheets, PDFs, zips extraídos): metadados em
-- project_assets + bytes no bucket `game-assets` do Supabase Storage.
--
-- O bucket é criado por este arquivo (INSERT idempotente em
-- storage.buckets): a Management API não tem endpoint de buckets
-- (POST /v1/projects/{ref}/storage/buckets devolveu 404 em 10/12/2026).
-- Pode rodar de novo sem problema.
--
-- Bucket PRIVADO (public=false): o preview e o download usam signed URLs
-- geradas com o JWT do dono (1h). O upload é direto do navegador, com RLS.
-- Limite por arquivo: 10 MB (file_size_limit do bucket + validação na rota).

insert into storage.buckets (id, name, public, file_size_limit)
values ('game-assets', 'game-assets', false, 10485760)
on conflict (id) do nothing;

-- Metadados dos assets (o Storage guarda só os bytes). O caminho lógico
-- (path) é o que o código do jogo referencia, ex.: assets/sprite.png.
-- storage_path é o caminho do objeto no bucket: <projectId>/<path>.
create table if not exists public.project_assets (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references public.studio_projects(id) on delete cascade,
  path text not null,
  storage_path text not null,
  mime_type text not null default 'application/octet-stream',
  size_bytes bigint not null default 0,
  kind text not null default 'file',
  created_at timestamptz not null default now(),
  unique (project_id, path)
);

create index if not exists project_assets_project_idx
  on public.project_assets (project_id, path);

alter table public.project_assets enable row level security;

drop policy if exists "project_assets_select_own" on public.project_assets;
create policy "project_assets_select_own" on public.project_assets
  for select to authenticated using (owner_id = (select auth.uid()));
drop policy if exists "project_assets_insert_own" on public.project_assets;
create policy "project_assets_insert_own" on public.project_assets
  for insert to authenticated with check (owner_id = (select auth.uid()));
drop policy if exists "project_assets_update_own" on public.project_assets;
create policy "project_assets_update_own" on public.project_assets
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (owner_id = (select auth.uid()));
drop policy if exists "project_assets_delete_own" on public.project_assets;
create policy "project_assets_delete_own" on public.project_assets
  for delete to authenticated using (owner_id = (select auth.uid()));

grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.project_assets to authenticated;

-- Políticas do bucket: só o dono do projeto mexe nos objetos, e só
-- dentro da pasta do próprio projeto (<projectId>/...). O `owner` do
-- objeto é o auth.uid() de quem fez o upload (o Storage preenche sozinho).
drop policy if exists "game-assets_select_own" on storage.objects;
create policy "game-assets_select_own" on storage.objects
  for select to authenticated
  using (bucket_id = 'game-assets' and owner = (select auth.uid()));

drop policy if exists "game-assets_insert_own_project" on storage.objects;
create policy "game-assets_insert_own_project" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'game-assets'
    and owner = (select auth.uid())
    and exists (
      select 1 from public.studio_projects p
      where p.id::text = split_part(name, '/', 1)
        and p.owner_id = (select auth.uid())
    )
  );

drop policy if exists "game-assets_update_own" on storage.objects;
create policy "game-assets_update_own" on storage.objects
  for update to authenticated
  using (bucket_id = 'game-assets' and owner = (select auth.uid()))
  with check (bucket_id = 'game-assets' and owner = (select auth.uid()));

drop policy if exists "game-assets_delete_own" on storage.objects;
create policy "game-assets_delete_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'game-assets' and owner = (select auth.uid()));
