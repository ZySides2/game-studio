-- Limites conhecidos por provedor/modelo (a verdade sobre o muro, não um
-- número digitado): janela de contexto, saída máxima, TPM/RPM/RPD/TPD.
-- Só entra aqui o que foi VERIFICADO (doc oficial ou erro real do
-- provedor). Sem linha para o modelo, o limite é "desconhecido" — o site
-- mostra isso no /apis e aprende com o primeiro 413/429 que informar o
-- número (o turno grava em provider_limits e passa a respeitá-lo).
--
-- Chave: (provider_kind, model_name, base_url). O base_url desambigua
-- modelos com o mesmo nome em provedores diferentes (ex.: gpt-oss-120b
-- na Groq e na SambaNova têm limites diferentes); '' é o genérico.
--
-- Pode rodar de novo sem problema (o seed usa ON CONFLICT DO NOTHING:
-- um limite aprendido nunca é apagado pelo seed).

create table if not exists public.provider_limits (
  id uuid primary key default gen_random_uuid(),
  provider_kind text not null,
  model_name text not null,
  base_url text not null default '',
  context_window_tokens int,
  max_output_tokens int,
  tpm_limit int,
  rpm_limit int,
  rpd_limit int,
  tpd_limit int,
  source text not null default 'documented' check (source in ('documented', 'learned')),
  source_detail text,
  learned_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (provider_kind, model_name, base_url)
);

create index if not exists provider_limits_model_idx
  on public.provider_limits (provider_kind, model_name);

alter table public.provider_limits enable row level security;

-- Limites são globais por modelo (não por usuário): qualquer usuário
-- autenticado lê; o aprendizado (turno, com o JWT da dona) e ajustes
-- manuais escrevem. O estúdio é de uso individual com login por e-mail
-- permitido.
drop policy if exists "provider_limits_select" on public.provider_limits;
create policy "provider_limits_select" on public.provider_limits
  for select to authenticated using (true);
drop policy if exists "provider_limits_insert" on public.provider_limits;
create policy "provider_limits_insert" on public.provider_limits
  for insert to authenticated with check (true);
drop policy if exists "provider_limits_update" on public.provider_limits;
create policy "provider_limits_update" on public.provider_limits
  for update to authenticated using (true) with check (true);
drop policy if exists "provider_limits_delete" on public.provider_limits;
create policy "provider_limits_delete" on public.provider_limits
  for delete to authenticated using (true);

grant usage on schema public to authenticated;
grant select, insert, update, delete on table public.provider_limits to authenticated;

-- Seed: só valores verificados em 10–11/12/2026.
-- Groq (plano gratuito, sem cartão): docs oficiais console.groq.com —
-- rate-limits (30 RPM, 1.000 RPD, 8.000 TPM, 200.000 TPD) e models
-- (contexto 131.072; saída máx. 65.536 no gpt-oss, 16.384 no Qwen3.8).
-- O TPM 8000 foi confirmado pelo erro 413 real da tarefa 14 (11/12/2026:
-- "TPM: Limit 8000, Requested 8172").
-- OpenRouter :free: 50 req/dia sem créditos comprados, 20 req/min
-- (conferido em 10/12/2026); TPM varia por modelo roteado (desconhecido).
insert into public.provider_limits
  (provider_kind, model_name, base_url, context_window_tokens, max_output_tokens, tpm_limit, rpm_limit, rpd_limit, tpd_limit, source, source_detail)
values
  ('openai_compatible', 'openai/gpt-oss-120b', 'https://api.groq.com/openai/v1', 131072, 65536, 8000, 30, 1000, 200000, 'documented', 'Groq docs — rate-limits e models (plano gratuito), conferido em 11/12/2026; TPM 8000 confirmado pelo erro 413 real da tarefa 14.'),
  ('openai_compatible', 'openai/gpt-oss-20b', 'https://api.groq.com/openai/v1', 131072, 65536, 8000, 30, 1000, 200000, 'documented', 'Groq docs — rate-limits e models (plano gratuito), conferido em 11/12/2026; TPM 8000 confirmado pelo erro 413 real da tarefa 14 (11/12/2026).'),
  ('openai_compatible', 'qwen/qwen3.8-27b', 'https://api.groq.com/openai/v1', 131072, 16384, 8000, 30, 1000, 200000, 'documented', 'Groq docs — rate-limits e models (plano gratuito), conferido em 11/12/2026.'),
  ('openai_compatible', 'openrouter/free', 'https://openrouter.ai/api/v1', null, null, null, 20, 50, null, 'documented', 'OpenRouter docs — modelos :free, conferido em 10/12/2026: 50 req/dia sem créditos comprados, 20 req/min. TPM varia por modelo roteado (desconhecido).')
on conflict (provider_kind, model_name, base_url) do nothing;
