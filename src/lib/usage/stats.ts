/**
 * Estatísticas de uso a partir de `usage_events` (Fase 3).
 *
 * Usado pela rota `GET /api/usage` e pela página `/uso` (dados iniciais).
 * "Hoje" usa o fuso America/Sao_Paulo (UTC-3 o ano todo). O gráfico diário
 * cobre sempre os últimos 7 dias, qualquer que seja o período escolhido.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  attachTodayUsage,
  listAgents,
  startOfTodaySaoPauloISO,
  todayUsageByAgent,
  type AgentWithUsage,
} from '@/lib/agents/store';

export const USAGE_RANGES = ['today', '7d', '30d', 'all'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Data (AAAA-MM-DD) de um instante no fuso America/Sao_Paulo. */
function spDateKey(iso: string): string {
  const d = new Date(new Date(iso).getTime() - 3 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function spLabel(dateKey: string): string {
  const [, m, d] = dateKey.split('-');
  return `${d}/${m}`;
}

interface UsageEventRow {
  agent_id: string | null;
  agent_name: string;
  provider_kind: string;
  model_name: string;
  kind: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  ok: boolean;
  error_code: string | null;
  created_at: string;
}

export interface UsageAgentStat {
  id: string | null;
  name: string;
  providerKind: string;
  tokens: number;
  costUsd: number | null;
  hasCost: boolean;
  calls: number;
  pct: number;
  errors429: number;
  usedTodayTokens: number;
  usedTodayPct: number;
  dailyTokenLimit: number;
  status: AgentWithUsage['status'];
  cooldownUntil: string | null;
}

export interface UsageStats {
  range: UsageRange;
  totals: { tokens: number; costUsd: number | null; calls: number };
  agents: UsageAgentStat[];
  daily: { date: string; label: string; tokens: number }[];
  workingNow: { agentId: string | null; name: string; at: string } | null;
}

export async function getUsageStats(
  supabase: SupabaseClient,
  ownerId: string,
  range: UsageRange
): Promise<UsageStats> {
  const now = new Date();
  const rangeStart =
    range === 'today'
      ? startOfTodaySaoPauloISO(now)
      : range === '7d'
        ? new Date(now.getTime() - 7 * DAY_MS).toISOString()
        : range === '30d'
          ? new Date(now.getTime() - 30 * DAY_MS).toISOString()
          : null;
  // Início dos últimos 7 dias (fuso SP) para o mini-gráfico.
  const chartStart = startOfTodaySaoPauloISO(new Date(now.getTime() - 6 * DAY_MS));

  const [agents, usedToday] = await Promise.all([
    listAgents(supabase),
    todayUsageByAgent(supabase, ownerId),
  ]);
  const withUsage = attachTodayUsage(agents, usedToday);
  // Agentes removidos não aparecem em lugar nenhum: os eventos deles
  // (agent_id vira null ao apagar) ficam fora de totais, ranking, gráfico
  // e "trabalhando agora".
  const liveIds = new Set(withUsage.map((a) => a.id));
  const isLiveEvent = (e: { agent_id: string | null }): boolean =>
    e.agent_id !== null && liveIds.has(e.agent_id);

  // Eventos do período escolhido.
  let eventsQuery = supabase
    .from('usage_events')
    .select(
      'agent_id,agent_name,provider_kind,model_name,kind,input_tokens,output_tokens,cost_usd,ok,error_code,created_at'
    )
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: false })
    .limit(5000);
  if (rangeStart) eventsQuery = eventsQuery.gte('created_at', rangeStart);
  const { data: eventsData, error: eventsError } = await eventsQuery;
  if (eventsError) throw new Error(eventsError.message);
  const events = ((eventsData ?? []) as UsageEventRow[]).filter(isLiveEvent);

  // Eventos dos últimos 7 dias para o gráfico (reaproveita a consulta
  // quando o período já é 7d).
  let chartEvents = events;
  if (range !== '7d') {
    const { data: chartData, error: chartError } = await supabase
      .from('usage_events')
      .select('agent_id,input_tokens,output_tokens,created_at')
      .eq('owner_id', ownerId)
      .gte('created_at', chartStart)
      .order('created_at', { ascending: false })
      .limit(5000);
    if (chartError) throw new Error(chartError.message);
    chartEvents = ((chartData ?? []) as UsageEventRow[]).filter(isLiveEvent);
  }

  // Último evento bem-sucedido (para o "trabalhando agora").
  const { data: lastData } = await supabase
    .from('usage_events')
    .select('agent_id,agent_name,created_at')
    .eq('owner_id', ownerId)
    .eq('ok', true)
    .order('created_at', { ascending: false })
    .limit(1);
  const last = (lastData ?? [])[0] as
    | { agent_id: string | null; agent_name: string; created_at: string }
    | undefined;
  const workingNow =
    last &&
    last.agent_id !== null &&
    liveIds.has(last.agent_id) &&
    now.getTime() - new Date(last.created_at).getTime() <= 10 * 60 * 1000
      ? { agentId: last.agent_id, name: last.agent_name, at: last.created_at }
      : null;

  // Totais do período.
  let totalTokens = 0;
  let totalCost = 0;
  let hasAnyCost = false;
  for (const e of events) {
    totalTokens += (e.input_tokens ?? 0) + (e.output_tokens ?? 0);
    if (e.cost_usd !== null && e.cost_usd !== undefined) {
      totalCost += e.cost_usd;
      hasAnyCost = true;
    }
  }

  // Agregado por agente (só agentes vivos chegam aqui; os removidos já
  // foram filtrados acima).
  interface Agg {
    tokens: number;
    cost: number;
    hasCost: boolean;
    calls: number;
    errors429: number;
  }
  const agg = new Map<string, Agg>();
  const nameByKey = new Map<string, { name: string; providerKind: string }>();
  for (const e of events) {
    const key = e.agent_id as string;
    const cur = agg.get(key) ?? { tokens: 0, cost: 0, hasCost: false, calls: 0, errors429: 0 };
    cur.tokens += (e.input_tokens ?? 0) + (e.output_tokens ?? 0);
    if (e.cost_usd !== null && e.cost_usd !== undefined) {
      cur.cost += e.cost_usd;
      cur.hasCost = true;
    }
    cur.calls += 1;
    if (!e.ok && e.error_code === 'rate_limit') cur.errors429 += 1;
    agg.set(key, cur);
    if (!nameByKey.has(key)) {
      nameByKey.set(key, { name: e.agent_name, providerKind: e.provider_kind });
    }
  }

  const byId = new Map(withUsage.map((a) => [a.id, a]));
  const stats: UsageAgentStat[] = [];
  for (const [key, a] of agg) {
    const base = byId.get(key);
    stats.push({
      id: base ? base.id : null,
      name: base ? base.displayName : (nameByKey.get(key)?.name ?? 'Agente'),
      providerKind: base ? base.providerKind : (nameByKey.get(key)?.providerKind ?? ''),
      tokens: a.tokens,
      costUsd: a.hasCost ? Number(a.cost.toFixed(6)) : null,
      hasCost: a.hasCost,
      calls: a.calls,
      pct: totalTokens > 0 ? Number(((a.tokens / totalTokens) * 100).toFixed(1)) : 0,
      errors429: a.errors429,
      usedTodayTokens: base ? base.usedTodayTokens : 0,
      usedTodayPct: base ? base.usedTodayPct : 0,
      dailyTokenLimit: base ? base.dailyTokenLimit : 0,
      status: base ? base.status : 'paused',
      cooldownUntil: base ? base.cooldownUntil : null,
    });
  }
  // Agentes cadastrados sem eventos no período também aparecem (com zero),
  // para o orçamento diário ficar visível.
  for (const a of withUsage) {
    if (!agg.has(a.id)) {
      stats.push({
        id: a.id,
        name: a.displayName,
        providerKind: a.providerKind,
        tokens: 0,
        costUsd: null,
        hasCost: false,
        calls: 0,
        pct: 0,
        errors429: 0,
        usedTodayTokens: a.usedTodayTokens,
        usedTodayPct: a.usedTodayPct,
        dailyTokenLimit: a.dailyTokenLimit,
        status: a.status,
        cooldownUntil: a.cooldownUntil,
      });
    }
  }
  stats.sort((x, y) => y.tokens - x.tokens || y.calls - x.calls);

  // Mini-gráfico: tokens por dia nos últimos 7 dias (fuso SP).
  const days: { date: string; label: string; tokens: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const key = spDateKey(new Date(now.getTime() - i * DAY_MS).toISOString());
    days.push({ date: key, label: spLabel(key), tokens: 0 });
  }
  const dayByKey = new Map(days.map((d) => [d.date, d]));
  for (const e of chartEvents) {
    const d = dayByKey.get(spDateKey(e.created_at));
    if (d) d.tokens += (e.input_tokens ?? 0) + (e.output_tokens ?? 0);
  }

  return {
    range,
    totals: {
      tokens: totalTokens,
      costUsd: hasAnyCost ? Number(totalCost.toFixed(6)) : null,
      calls: events.length,
    },
    agents: stats,
    daily: days,
    workingNow,
  };
}
