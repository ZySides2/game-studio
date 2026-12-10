/**
 * Validação do corpo das rotas de agentes. Devolve os campos limpos ou uma
 * mensagem de erro em pt-BR. Nunca aceita `api_key_enc` do navegador: a
 * chave em texto puro vem em `apiKey` e é cifrada no servidor.
 */
import { isProviderKind, type ProviderKind } from '@/lib/agents/store';

export interface AgentForm {
  displayName: string;
  providerKind: ProviderKind;
  baseUrl: string | null;
  modelName: string;
  apiKey: string;
  capabilities: string[];
  dailyTokenLimit: number;
  priceInPer1m: number | null;
  priceOutPer1m: number | null;
  priority: number;
  isEnabled: boolean;
}

const KNOWN_CAPABILITIES = ['code', 'planning', 'chat'];

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function asPrice(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = asNumber(value);
  return n !== null && n >= 0 ? n : null;
}

export function parseAgentForm(
  body: Record<string, unknown>,
  opts: { partial: boolean }
): { ok: true; form: Partial<AgentForm> & { apiKey: string } } | { ok: false; error: string } {
  const form: Partial<AgentForm> & { apiKey: string } = { apiKey: '' };
  const need = (field: string) => !opts.partial || body[field] !== undefined;

  if (need('displayName')) {
    const displayName = asString(body.displayName);
    if (!displayName || displayName.length > 60) {
      return { ok: false, error: 'Dê um nome ao agente (até 60 caracteres).' };
    }
    form.displayName = displayName;
  }
  if (need('providerKind')) {
    if (!isProviderKind(body.providerKind)) {
      return { ok: false, error: 'Provedor inválido.' };
    }
    form.providerKind = body.providerKind;
  }
  if (need('modelName')) {
    const modelName = asString(body.modelName);
    if (!modelName || modelName.length > 120) {
      return { ok: false, error: 'Informe o nome do modelo (até 120 caracteres).' };
    }
    form.modelName = modelName;
  }
  if (need('baseUrl')) {
    const baseUrl = asString(body.baseUrl);
    const kind = form.providerKind ?? (body.providerKind as ProviderKind | undefined);
    if (kind === 'openai_compatible') {
      if (!baseUrl) {
        return { ok: false, error: 'Informe a URL base do provedor.' };
      }
      try {
        const url = new URL(baseUrl);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') {
          return { ok: false, error: 'A URL base precisa começar com https://.' };
        }
      } catch {
        return { ok: false, error: 'A URL base não é uma URL válida.' };
      }
    }
    form.baseUrl = baseUrl || null;
  }
  if (body.apiKey !== undefined) {
    const apiKey = asString(body.apiKey);
    if (apiKey && apiKey.length < 8) {
      return { ok: false, error: 'A chave parece curta demais. Confira e cole de novo.' };
    }
    form.apiKey = apiKey;
  }
  if (body.capabilities !== undefined) {
    const caps = Array.isArray(body.capabilities)
      ? body.capabilities.filter((c): c is string => typeof c === 'string')
      : [];
    form.capabilities = caps.filter((c) => KNOWN_CAPABILITIES.includes(c));
  }
  if (body.dailyTokenLimit !== undefined) {
    const n = asNumber(body.dailyTokenLimit);
    if (n === null || !Number.isInteger(n) || n < 1000 || n > 100_000_000) {
      return { ok: false, error: 'O limite diário precisa ser um número entre 1.000 e 100.000.000.' };
    }
    form.dailyTokenLimit = n;
  }
  if (body.priceInPer1m !== undefined) {
    form.priceInPer1m = asPrice(body.priceInPer1m);
    if (body.priceInPer1m !== null && body.priceInPer1m !== '' && form.priceInPer1m === null) {
      return { ok: false, error: 'O preço de entrada precisa ser um número maior ou igual a zero.' };
    }
  }
  if (body.priceOutPer1m !== undefined) {
    form.priceOutPer1m = asPrice(body.priceOutPer1m);
    if (body.priceOutPer1m !== null && body.priceOutPer1m !== '' && form.priceOutPer1m === null) {
      return { ok: false, error: 'O preço de saída precisa ser um número maior ou igual a zero.' };
    }
  }
  if (body.priority !== undefined) {
    const n = asNumber(body.priority);
    if (n === null || !Number.isInteger(n) || n < 0 || n > 10000) {
      return { ok: false, error: 'A prioridade precisa ser um número entre 0 e 10000.' };
    }
    form.priority = n;
  }
  if (body.isEnabled !== undefined) {
    form.isEnabled = body.isEnabled === true;
  }
  return { ok: true, form };
}
