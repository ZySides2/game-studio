-- Capa dos jogos
alter table public.studio_projects add column if not exists cover_data_url text;

-- Agentes (cada API cadastrada)
create table if not exists public.ai_agents (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  display_name text not null,
  provider_kind text not null check (provider_kind in ('anthropic','google','openai_compatible')),
  base_url text,                         -- só para openai_compatible
  model_name text not null,
  api_key_enc text not null,             -- AES-256-GCM; nunca devolver ao navegador
  key_last4 text not null,
  capabilities text[] not null default '{}',   -- dicas (ex.: code, planning, chat), NÃO são papéis fixos
  daily_token_limit bigint not null default 200000,
  price_in_per_1m numeric,               -- preenchidos pelo usuário; null = custo desconhecido
  price_out_per_1m numeric,
  priority integer not null default 100,
  is_enabled boolean not null default true,
  cooldown_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Eventos de uso (base da aba Uso e do orçamento diário)
create table if not exists public.usage_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  agent_id uuid references public.ai_agents(id) on delete set null,
  agent_name text not null,
  provider_kind text not null,
  model_name text not null,
  project_id uuid references public.studio_projects(id) on delete set null,
  kind text not null check (kind in ('papo','pedido','equipe','planejador','turno','teste','revisao')),
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cost_usd numeric,
  ok boolean not null default true,
  error_code text,
  created_at timestamptz not null default now()
);
create index if not exists usage_events_owner_time_idx on public.usage_events (owner_id, created_at desc);
create index if not exists usage_events_agent_idx on public.usage_events (agent_id);

-- Mensagens dos 3 chats
create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid references public.studio_projects(id) on delete cascade,  -- null = Papo (global)
  channel text not null check (channel in ('pedidos','equipe','papo')),
  author_type text not null check (author_type in ('user','agent','system')),
  agent_id uuid references public.ai_agents(id) on delete set null,
  author_name text not null,
  content text not null,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  check ((channel = 'papo') = (project_id is null))
);
create index if not exists chat_messages_lookup_idx
  on public.chat_messages (owner_id, channel, project_id, created_at);

-- RLS + permissões (o GRANT é obrigatório neste projeto Supabase)
alter table public.ai_agents enable row level security;
alter table public.usage_events enable row level security;
alter table public.chat_messages enable row level security;

do $$
declare t text;
begin
  foreach t in array array['ai_agents','usage_events','chat_messages'] loop
    execute format('drop policy if exists %I on public.%I', t || '_own', t);
    execute format(
      'create policy %I on public.%I for all to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()))',
      t || '_own', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;
