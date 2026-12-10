-- Revisão do plano também grava uso (kind 'revisao'): o CHECK criado em
-- 002_v2.sql não incluía 'revisao', então os inserts de revisão falhavam
-- com check violation (engolido pelo try/catch de recordUsageEvent).
alter table public.usage_events drop constraint if exists usage_events_kind_check;
alter table public.usage_events add constraint usage_events_kind_check
  check (kind in ('papo','pedido','equipe','planejador','turno','teste','revisao'));
