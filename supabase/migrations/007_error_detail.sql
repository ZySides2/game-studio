-- Fase 1, item 4: detalhe legível do erro em usage_events.
-- error_detail guarda os primeiros ~300 caracteres do corpo do erro do
-- provedor (ex.: o json_validate_failed do Groq com o failed_generation),
-- para o diagnóstico não depender mais de adivinhar pelo error_code.
-- Coluna nova numa tabela que já tem GRANT para authenticated (002_v2.sql):
-- grants são por tabela, então nenhuma permissão nova é necessária.
-- Pode rodar de novo sem problema (IF NOT EXISTS).

alter table public.usage_events
  add column if not exists error_detail text;
