/**
 * Acesso à tabela `provider_limits` (migração 006): os limites REAIS por
 * provedor/modelo — janela de contexto, saída máxima, TPM/RPM/RPD/TPD.
 * Só entra aqui o que foi verificado (doc oficial ou erro real); NULL é
 * "desconhecido", nunca inventado. Defensivo: sem a migração aplicada,
 * devolve a lista vazia e o chamador segue sem os limites.
 *
 * Espelho de `src/lib/limits/store.ts` (só os imports mudam).
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import type { ProviderLimit } from './types.ts';

function toProviderLimit(row: Record<string, unknown>): ProviderLimit {
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  return {
    providerKind: typeof row.provider_kind === 'string' ? row.provider_kind : '',
    modelName: typeof row.model_name === 'string' ? row.model_name : '',
    baseUrl: typeof row.base_url === 'string' ? row.base_url : '',
    contextWindowTokens: num(row.context_window_tokens),
    maxOutputTokens: num(row.max_output_tokens),
    tpmLimit: num(row.tpm_limit),
    rpmLimit: num(row.rpm_limit),
    rpdLimit: num(row.rpd_limit),
    tpdLimit: num(row.tpd_limit),
    source: row.source === 'learned' ? 'learned' : 'documented',
    sourceDetail: typeof row.source_detail === 'string' ? row.source_detail : null,
    learnedAt: typeof row.learned_at === 'string' ? row.learned_at : null,
  };
}

export async function listProviderLimits(
  supabase: SupabaseClient
): Promise<ProviderLimit[]> {
  try {
    const { data, error } = await supabase
      .from('provider_limits')
      .select('*')
      .order('provider_kind')
      .order('model_name');
    if (error || !Array.isArray(data)) return [];
    return (data as Array<Record<string, unknown>>).map(toProviderLimit);
  } catch {
    return [];
  }
}

/**
 * Limite do agente: casa exata por (provedor, modelo, baseUrl) e, sem
 * ela, a genérica (baseUrl ''). Sem linha, null = desconhecido.
 */
export function findProviderLimit(
  limits: ProviderLimit[],
  providerKind: string,
  modelName: string,
  baseUrl: string | null
): ProviderLimit | null {
  const base = baseUrl ?? '';
  return (
    limits.find(
      (l) => l.providerKind === providerKind && l.modelName === modelName && l.baseUrl === base
    ) ??
    limits.find(
      (l) => l.providerKind === providerKind && l.modelName === modelName && l.baseUrl === ''
    ) ??
    null
  );
}

/**
 * Limite conhecido do modelo (tabela provider_limits): carrega a linha do
 * agente e casa exata por (provedor, modelo, baseUrl) e, sem ela, a
 * genérica (baseUrl ''). Sem linha ou sem tabela, devolve null — o
 * chamador segue com os tetos padrão. Nunca lança.
 */
export async function loadProviderLimit(
  supabase: SupabaseClient,
  providerKind: string,
  modelName: string,
  baseUrl: string | null
): Promise<ProviderLimit | null> {
  try {
    const { data, error } = await supabase
      .from('provider_limits')
      .select('*')
      .eq('provider_kind', providerKind)
      .eq('model_name', modelName);
    if (error || !Array.isArray(data)) return null;
    return findProviderLimit(
      (data as Array<Record<string, unknown>>).map(toProviderLimit),
      providerKind,
      modelName,
      baseUrl
    );
  } catch {
    return null;
  }
}
