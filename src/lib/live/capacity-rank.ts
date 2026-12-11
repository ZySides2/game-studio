/**
 * Subida por capacidade (Fase 1, item 2): após a falha de qualidade
 * repetida (o mesmo agente tentou de novo e falhou), o bastão SOBE a
 * escada dos agentes GRATUITOS habilitados — do menor para o maior — em
 * vez de rodar por menor % do orçamento do dia.
 *
 * A escada é ordenada a partir de dados, nunca hardcoded por provedor:
 * - preço 0 (price_in_per_1m = 0 E price_out_per_1m = 0) = gratuito.
 *   Preço NULL (desconhecido) NÃO é gratuito: nunca se escala para um
 *   agente que pode ser pago.
 * - capacidade = (janela de contexto, saída máxima) de `provider_limits`
 *   + porte do modelo (ex.: 120b > 20b) como desempate — os dois Groq
 *   têm a mesma janela (131072) e a mesma saída (65536), então sem o
 *   porte o degrau 20b → 120b seria arbitrário.
 * - a subida é de UM degrau por vez (o menor agente mais capaz que o
 *   que falhou), não um salto direto ao topo.
 *
 * Quando a capacidade do agente que falhou é conhecida e não há degrau
 * acima (ele já é o maior gratuito), NÃO há fallback para baixo: null
 * (a tarefa fica pending) — descer para um modelo menor é a batata
 * quente que esta fase está matando. O fallback para o seletor antigo
 * (rodízio por menor %) só existe quando a capacidade é desconhecida
 * (sem linha em provider_limits e sem porte no nome do modelo).
 * Puro — testável.
 */
import {
  selectNextAvailableAgent,
  type AgentContext,
} from '@/lib/state-machine/task-state-machine';

export interface CapacityEntry {
  agentId: string;
  providerKind: string;
  modelName: string;
  baseUrl: string | null;
  priceInPer1m: number | null;
  priceOutPer1m: number | null;
  isEnabled: boolean;
  contextWindowTokens: number | null;
  maxOutputTokens: number | null;
}

/** Gratuito = preço de entrada E de saída exatamente 0. NULL não é grátis. */
export function isFreeEntry(entry: CapacityEntry): boolean {
  return entry.priceInPer1m === 0 && entry.priceOutPer1m === 0;
}

/**
 * Porte do modelo, extraído do nome (ex.: "gpt-oss-120b" → 120,
 * "qwen3.8-27b" → 27, "llama-3.3-70b-instruct" → 70). Só o ÚLTIMO
 * número seguido de "b" conta (o "3.8" de qwen3.8 não é porte). 0 =
 * sem porte no nome. Heurística de desempate, não verdade absoluta.
 */
export function parseModelScale(modelName: string): number {
  const slug = modelName.split('/').pop() ?? modelName;
  const matches = [...slug.matchAll(/(\d+(?:\.\d+)?)b(?![a-z0-9])/gi)];
  if (matches.length === 0) return 0;
  const last = matches[matches.length - 1]?.[1];
  const n = last === undefined ? NaN : Number(last);
  return Number.isFinite(n) ? n : 0;
}

/** Chave de capacidade: (contexto, saída, porte) — lexicográfica. */
export type CapacityKey = [number, number, number];

export function capacityKey(entry: CapacityEntry): CapacityKey {
  return [
    entry.contextWindowTokens ?? 0,
    entry.maxOutputTokens ?? 0,
    parseModelScale(entry.modelName),
  ];
}

function compareKeys(a: CapacityKey, b: CapacityKey): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0);
  }
  return 0;
}

/** Agentes gratuitos habilitados, do MAIOR para o menor. */
export function rankFreeAgentsByCapacity(entries: CapacityEntry[]): CapacityEntry[] {
  return entries
    .filter((e) => e.isEnabled && isFreeEntry(e))
    .sort((a, b) => {
      const c = compareKeys(capacityKey(b), capacityKey(a));
      return c !== 0 ? c : a.agentId.localeCompare(b.agentId);
    });
}

/**
 * Degraus acima do agente que falhou: gratuitos habilitados estritamente
 * mais capazes que ele, do MENOR degrau para o maior. Agente pago que
 * falhou não está na escada — sua capacidade é a régua, não o degrau.
 */
export function capacityStepsAbove(
  entries: CapacityEntry[],
  failedAgentId: string
): CapacityEntry[] {
  const failed = entries.find((e) => e.agentId === failedAgentId);
  const failedKey: CapacityKey = failed ? capacityKey(failed) : [0, 0, 0];
  return rankFreeAgentsByCapacity(entries)
    .filter((e) => compareKeys(capacityKey(e), failedKey) > 0)
    .sort((a, b) => {
      const c = compareKeys(capacityKey(a), capacityKey(b));
      return c !== 0 ? c : a.agentId.localeCompare(b.agentId);
    });
}

/**
 * Sucessor da falha de qualidade repetida: o primeiro degrau acima que
 * estiver disponível (habilitado, sem cooldown, com orçamento e com as
 * capacidades da tarefa — a disponibilidade é a mesma do seletor).
 * - Agente pago que falhou: desce para o melhor gratuito disponível
 *   (nunca se escala PARA pago; o topo gratuito é o refúgio).
 * - Capacidade conhecida e sem degrau acima: null (não desce).
 * - Capacidade desconhecida (chave 0,0,0) ou nenhuma entrada: rodízio
 *   restrito aos gratuitos (seletor antigo, excluindo quem falhou e,
 *   em último caso, sem exclusão) — sem dados não dá para ordenar.
 */
export function selectQualitySuccessor(
  contexts: AgentContext[],
  requiredCapabilities: string[],
  entries: CapacityEntry[],
  failedAgentId: string,
  now: Date
): AgentContext | null {
  if (entries.length === 0) {
    return (
      selectNextAvailableAgent(contexts, requiredCapabilities, failedAgentId, now) ??
      selectNextAvailableAgent(contexts, requiredCapabilities, null, now)
    );
  }
  const failed = entries.find((e) => e.agentId === failedAgentId);
  const steps =
    failed !== undefined && !isFreeEntry(failed)
      ? rankFreeAgentsByCapacity(entries)
      : capacityStepsAbove(entries, failedAgentId);
  for (const step of steps) {
    const available = selectNextAvailableAgent(
      contexts.filter((c) => c.id === step.agentId),
      requiredCapabilities,
      null,
      now
    );
    if (available) return available;
  }
  const failedKnown =
    failed !== undefined && compareKeys(capacityKey(failed), [0, 0, 0]) > 0;
  if (failedKnown) return null;
  const freeIds = new Set(entries.filter(isFreeEntry).map((e) => e.agentId));
  const freeContexts = contexts.filter((c) => freeIds.has(c.id));
  return (
    selectNextAvailableAgent(freeContexts, requiredCapabilities, failedAgentId, now) ??
    selectNextAvailableAgent(freeContexts, requiredCapabilities, null, now)
  );
}
