/**
 * Acesso às tabelas `ai_agents` e `usage_events` (migração 002_v2.sql).
 *
 * Regras de segurança:
 * - Toda consulta usa o cliente do usuário logado (RLS: cada um só vê as
 *   próprias linhas).
 * - NUNCA devolver `api_key_enc` ao navegador: os selects públicos usam
 *   lista explícita de colunas. A chave cifrada só é lida no servidor, na
 *   hora de chamar o provedor.
 * - `usage_events` sempre grava os tokens REAIS devolvidos pela API.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import type { ProviderKind } from './adapters.ts';

export type { ProviderKind };

export interface AgentPublic {
  id: string;
  displayName: string;
  providerKind: ProviderKind;
  baseUrl: string | null;
  modelName: string;
  keyLast4: string;
  capabilities: string[];
  dailyTokenLimit: number;
  priceInPer1m: number | null;
  priceOutPer1m: number | null;
  priority: number;
  isEnabled: boolean;
  cooldownUntil: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Linha completa, só para uso no servidor (inclui a chave cifrada). */
export interface AgentRow extends AgentPublic {
  apiKeyEnc: string;
}

const PUBLIC_COLUMNS =
  'id,display_name,provider_kind,base_url,model_name,key_last4,capabilities,daily_token_limit,price_in_per_1m,price_out_per_1m,priority,is_enabled,cooldown_until,created_at,updated_at';

const ALL_COLUMNS = `${PUBLIC_COLUMNS},api_key_enc`;

interface AgentDbRow {
  id: string;
  display_name: string;
  provider_kind: ProviderKind;
  base_url: string | null;
  model_name: string;
  key_last4: string;
  capabilities: string[];
  daily_token_limit: number;
  price_in_per_1m: number | null;
  price_out_per_1m: number | null;
  priority: number;
  is_enabled: boolean;
  cooldown_until: string | null;
  created_at: string;
  updated_at: string;
  api_key_enc?: string;
}

function toPublic(r: AgentDbRow): AgentPublic {
  return {
    id: r.id,
    displayName: r.display_name,
    providerKind: r.provider_kind,
    baseUrl: r.base_url,
    modelName: r.model_name,
    keyLast4: r.key_last4,
    capabilities: r.capabilities ?? [],
    dailyTokenLimit: r.daily_token_limit,
    priceInPer1m: r.price_in_per_1m,
    priceOutPer1m: r.price_out_per_1m,
    priority: r.priority,
    isEnabled: r.is_enabled,
    cooldownUntil: r.cooldown_until,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toRow(r: AgentDbRow): AgentRow {
  return { ...toPublic(r), apiKeyEnc: r.api_key_enc ?? '' };
}

export const PROVIDER_KINDS: ProviderKind[] = ['anthropic', 'google', 'openai_compatible'];

/** Agente com o uso de hoje e o status derivado (para a tela /apis). */
export interface AgentWithUsage extends AgentPublic {
  usedTodayTokens: number;
  usedTodayPct: number;
  status: 'available' | 'warning' | 'exhausted' | 'cooldown' | 'paused';
}

export function attachTodayUsage(
  agents: AgentPublic[],
  usage: Map<string, number>,
  now = Date.now()
): AgentWithUsage[] {
  return agents.map((agent) => {
    const usedTodayTokens = usage.get(agent.id) ?? 0;
    const usedTodayPct =
      agent.dailyTokenLimit > 0
        ? Number(((usedTodayTokens / agent.dailyTokenLimit) * 100).toFixed(1))
        : 0;
    const inCooldown =
      agent.cooldownUntil !== null && new Date(agent.cooldownUntil).getTime() > now;
    const status: AgentWithUsage['status'] = !agent.isEnabled
      ? 'paused'
      : inCooldown
        ? 'cooldown'
        : usedTodayPct >= 100
          ? 'exhausted'
          : usedTodayPct >= 85
            ? 'warning'
            : 'available';
    return { ...agent, usedTodayTokens, usedTodayPct, status };
  });
}

export function isProviderKind(value: unknown): value is ProviderKind {
  return typeof value === 'string' && (PROVIDER_KINDS as string[]).includes(value);
}

export async function listAgents(supabase: SupabaseClient): Promise<AgentPublic[]> {
  const { data, error } = await supabase
    .from('ai_agents')
    .select(PUBLIC_COLUMNS)
    .order('priority', { ascending: true })
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  return ((data ?? []) as AgentDbRow[]).map(toPublic);
}

export async function getAgent(supabase: SupabaseClient, id: string): Promise<AgentPublic | null> {
  const { data, error } = await supabase
    .from('ai_agents')
    .select(PUBLIC_COLUMNS)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toPublic(data as AgentDbRow) : null;
}

/** Só no servidor: devolve a linha com a chave cifrada para chamar o provedor. */
export async function getAgentWithKey(
  supabase: SupabaseClient,
  id: string
): Promise<AgentRow | null> {
  const { data, error } = await supabase
    .from('ai_agents')
    .select(ALL_COLUMNS)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toRow(data as AgentDbRow) : null;
}

export interface CreateAgentInput {
  displayName: string;
  providerKind: ProviderKind;
  baseUrl: string | null;
  modelName: string;
  apiKeyEnc: string;
  keyLast4: string;
  capabilities: string[];
  dailyTokenLimit: number;
  priceInPer1m: number | null;
  priceOutPer1m: number | null;
  priority: number;
}

export async function createAgent(
  supabase: SupabaseClient,
  ownerId: string,
  input: CreateAgentInput
): Promise<AgentPublic> {
  const { data, error } = await supabase
    .from('ai_agents')
    .insert({
      owner_id: ownerId,
      display_name: input.displayName,
      provider_kind: input.providerKind,
      base_url: input.baseUrl,
      model_name: input.modelName,
      api_key_enc: input.apiKeyEnc,
      key_last4: input.keyLast4,
      capabilities: input.capabilities,
      daily_token_limit: input.dailyTokenLimit,
      price_in_per_1m: input.priceInPer1m,
      price_out_per_1m: input.priceOutPer1m,
      priority: input.priority,
    })
    .select(PUBLIC_COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return toPublic(data as AgentDbRow);
}

export interface UpdateAgentInput {
  displayName?: string;
  providerKind?: ProviderKind;
  baseUrl?: string | null;
  modelName?: string;
  apiKeyEnc?: string;
  keyLast4?: string;
  capabilities?: string[];
  dailyTokenLimit?: number;
  priceInPer1m?: number | null;
  priceOutPer1m?: number | null;
  priority?: number;
  isEnabled?: boolean;
  cooldownUntil?: string | null;
}

export async function updateAgent(
  supabase: SupabaseClient,
  id: string,
  patch: UpdateAgentInput
): Promise<AgentPublic | null> {
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.displayName !== undefined) row.display_name = patch.displayName;
  if (patch.providerKind !== undefined) row.provider_kind = patch.providerKind;
  if (patch.baseUrl !== undefined) row.base_url = patch.baseUrl;
  if (patch.modelName !== undefined) row.model_name = patch.modelName;
  if (patch.apiKeyEnc !== undefined) row.api_key_enc = patch.apiKeyEnc;
  if (patch.keyLast4 !== undefined) row.key_last4 = patch.keyLast4;
  if (patch.capabilities !== undefined) row.capabilities = patch.capabilities;
  if (patch.dailyTokenLimit !== undefined) row.daily_token_limit = patch.dailyTokenLimit;
  if (patch.priceInPer1m !== undefined) row.price_in_per_1m = patch.priceInPer1m;
  if (patch.priceOutPer1m !== undefined) row.price_out_per_1m = patch.priceOutPer1m;
  if (patch.priority !== undefined) row.priority = patch.priority;
  if (patch.isEnabled !== undefined) row.is_enabled = patch.isEnabled;
  if (patch.cooldownUntil !== undefined) row.cooldown_until = patch.cooldownUntil;
  const { data, error } = await supabase
    .from('ai_agents')
    .update(row)
    .eq('id', id)
    .select(PUBLIC_COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toPublic(data as AgentDbRow) : null;
}

export async function deleteAgent(supabase: SupabaseClient, id: string): Promise<void> {
  const { error } = await supabase.from('ai_agents').delete().eq('id', id);
  if (error) throw new Error(error.message);
}

/**
 * Disjuntor (Fase 1, item 3): agente com 2 falhas SEGUIDAS nos últimos
 * 60 min fica fora da rotação por 30 min (`cooldown_until = agora + 30 min`).
 * Roda no caminho de seleção, ANTES de escolher o agente — quem acabou de
 * falhar duas vezes não é escolhido de novo nesta seleção. Falhas de teste
 * manual de chave (`kind = 'teste'`) não contam: testar a chave não é o
 * motor falhando. Falhas de taxa (rate limit) também não contam: o provedor
 * já dá a elas o cooldown próprio via Retry-After (Fase 1, item 5) — um
 * estouro de TPM que o provedor liberaria em ~60s não pode parar o jogo
 * por 30 min. Nunca lança: se a consulta ou a gravação falhar, a seleção
 * segue com os agentes como estavam. Já em cooldown, não estende: senão
 * cada seleção adiaria a volta para sempre. A UI da aba APIs já mostra o
 * chip "Em cooldown" + "Em cooldown até {hora}" a partir de
 * `cooldown_until` — o disjuntor aparece ali sem nenhuma tela nova.
 */
export const CIRCUIT_BREAKER_WINDOW_MINUTES = 60;
export const CIRCUIT_BREAKER_COOLDOWN_MINUTES = 30;

/**
 * Códigos de erro de taxa (rate limit). O provedor já dá a essas falhas
 * o cooldown próprio via Retry-After (Fase 1, item 5, clamp [10,300]s):
 * um estouro de TPM que o provedor liberaria em ~60s não pode parar o
 * jogo por 30 min — por isso elas NÃO entram na contagem do disjuntor
 * (provado 2026-12-11 03:11: após a rajada de rate_limits TPM 8000, os
 * 3 agentes caíram em cooldown de 30 min e o jogo parou). '429' e
 * 'provider_429' nunca foram gravados — o 429 vira 'rate_limit' em
 * `errorCodeOf` — mas ficam aqui por defesa: se algum caminho gravar o
 * código cru, ele também não conta.
 */
export const RATE_LIMIT_ERROR_CODES: ReadonlySet<string> = new Set([
  'rate_limit',
  'provider_413',
  'provider_429',
  '429',
]);

/** Puro: o código de erro é uma falha de taxa (já tem cooldown próprio)? */
export function isRateLimitErrorCode(code: string | null | undefined): boolean {
  return typeof code === 'string' && RATE_LIMIT_ERROR_CODES.has(code);
}

export interface BreakerEventRow {
  ok: unknown;
  error_code?: unknown;
}

/**
 * Puro: dos eventos recentes (ordem decrescente, já dentro da janela),
 * tira as falhas de taxa e devolve o `ok` dos 2 últimos contáveis.
 * Falha com `error_code` nulo ou desconhecido CONTA (fail closed — só o
 * código de taxa conhecido fica de fora). Uma falha de taxa entre duas
 * de qualidade não quebra a sequência: ela não entra na contagem.
 */
export function countableLastTwo(events: BreakerEventRow[]): boolean[] {
  const out: boolean[] = [];
  for (const e of events) {
    if (
      e.ok === false &&
      isRateLimitErrorCode(typeof e.error_code === 'string' ? e.error_code : null)
    ) {
      continue;
    }
    out.push(e.ok === true);
    if (out.length === 2) break;
  }
  return out;
}

/** Puro: os 2 últimos eventos (já dentro da janela) disparam o disjuntor? */
export function shouldTripBreaker(lastTwoOk: boolean[]): boolean {
  return lastTwoOk.length === 2 && lastTwoOk.every((ok) => ok === false);
}

export async function applyCircuitBreaker<T extends AgentPublic>(
  supabase: SupabaseClient,
  agents: T[]
): Promise<T[]> {
  const now = Date.now();
  const windowStart = new Date(
    now - CIRCUIT_BREAKER_WINDOW_MINUTES * 60 * 1000
  ).toISOString();
  let changed = false;
  const next = await Promise.all(
    agents.map(async (agent) => {
      if (
        agent.cooldownUntil !== null &&
        new Date(agent.cooldownUntil).getTime() > now
      ) {
        return agent;
      }
      let lastTwo: boolean[];
      try {
        const { data, error } = await supabase
          .from('usage_events')
          .select('ok, error_code')
          .eq('agent_id', agent.id)
          .neq('kind', 'teste')
          .gt('created_at', windowStart)
          .order('created_at', { ascending: false })
          .limit(20);
        if (error || !Array.isArray(data)) return agent;
        lastTwo = countableLastTwo(data as BreakerEventRow[]);
      } catch {
        return agent;
      }
      if (!shouldTripBreaker(lastTwo)) return agent;
      const until = new Date(
        now + CIRCUIT_BREAKER_COOLDOWN_MINUTES * 60 * 1000
      ).toISOString();
      try {
        await updateAgent(supabase, agent.id, { cooldownUntil: until });
      } catch {
        // Sem o cooldown gravado o agente continuaria elegível no banco;
        // mesmo assim marca na memória desta seleção para não escolhê-lo agora.
      }
      changed = true;
      const updated = { ...agent, cooldownUntil: until };
      if ('status' in updated) {
        (updated as { status: unknown }).status = 'cooldown';
      }
      return updated;
    })
  );
  return changed ? next : agents;
}

/** Custo em dólares com os preços informados pelo usuário; null quando não há preço. */
export function computeCostUsd(
  inputTokens: number,
  outputTokens: number,
  priceInPer1m: number | null,
  priceOutPer1m: number | null
): number | null {
  if (priceInPer1m === null || priceOutPer1m === null) return null;
  const cost = (inputTokens / 1_000_000) * priceInPer1m + (outputTokens / 1_000_000) * priceOutPer1m;
  return Number(cost.toFixed(6));
}

export type UsageKind = 'papo' | 'pedido' | 'equipe' | 'planejador' | 'turno' | 'teste' | 'revisao';

export interface RecordUsageInput {
  ownerId: string;
  agentId: string | null;
  agentName: string;
  providerKind: string;
  modelName: string;
  projectId?: string | null;
  kind: UsageKind;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  ok: boolean;
  errorCode?: string | null;
  /**
   * Detalhe legível do erro (Fase 1, item 4): os primeiros ~300 caracteres
   * do corpo do erro do provedor — ex.: o json_validate_failed do Groq
   * com o failed_generation. Cortado aqui, não em cada call site.
   */
  errorDetail?: string | null;
}

/** Teto do error_detail: 300 caracteres; vazio vira null. */
export const MAX_ERROR_DETAIL_CHARS = 300;

export function capErrorDetail(text: string | null | undefined): string | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  return trimmed ? trimmed.slice(0, MAX_ERROR_DETAIL_CHARS) : null;
}

/** Grava um evento de uso. Nunca lança: falha de gravação não pode quebrar a resposta. */
export async function recordUsageEvent(
  supabase: SupabaseClient,
  input: RecordUsageInput
): Promise<void> {
  try {
    const { error } = await supabase.from('usage_events').insert({
      owner_id: input.ownerId,
      agent_id: input.agentId,
      agent_name: input.agentName,
      provider_kind: input.providerKind,
      model_name: input.modelName,
      project_id: input.projectId ?? null,
      kind: input.kind,
      input_tokens: input.inputTokens,
      output_tokens: input.outputTokens,
      cost_usd: input.costUsd,
      ok: input.ok,
      error_code: input.errorCode ?? null,
      error_detail: capErrorDetail(input.errorDetail),
    });
    if (error) console.error('[usage_events] falha ao gravar:', error.message);
  } catch (err) {
    console.error('[usage_events] falha ao gravar:', err instanceof Error ? err.message : err);
  }
}

/** Início de hoje no fuso America/Sao_Paulo (UTC-3 o ano todo, sem horário de verão). */
export function startOfTodaySaoPauloISO(now = new Date()): string {
  const sp = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  return new Date(
    Date.UTC(sp.getUTCFullYear(), sp.getUTCMonth(), sp.getUTCDate(), 3, 0, 0)
  ).toISOString();
}

/** Tokens (entrada + saída) usados hoje por agente. Devolve mapa agentId → tokens. */
export async function todayUsageByAgent(
  supabase: SupabaseClient,
  ownerId: string
): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  const { data, error } = await supabase
    .from('usage_events')
    .select('agent_id,input_tokens,output_tokens')
    .eq('owner_id', ownerId)
    .gte('created_at', startOfTodaySaoPauloISO());
  if (error) throw new Error(error.message);
  for (const row of (data ?? []) as {
    agent_id: string | null;
    input_tokens: number;
    output_tokens: number;
  }[]) {
    if (!row.agent_id) continue;
    totals.set(
      row.agent_id,
      (totals.get(row.agent_id) ?? 0) + (row.input_tokens ?? 0) + (row.output_tokens ?? 0)
    );
  }
  return totals;
}
