import { redirect } from 'next/navigation';
import { getUserClient } from '@/lib/auth/server';
import { isKeysSecretConfigured } from '@/lib/crypto/keys';
import {
  attachTodayUsage,
  listAgents,
  todayUsageByAgent,
  type AgentWithUsage,
} from '@/lib/agents/store';
import { findProviderLimit, listProviderLimits } from '@/lib/limits/store';
import { ApisManager } from '@/components/ApisManager';

export const dynamic = 'force-dynamic';

export default async function ApisPage() {
  const ctx = await getUserClient();
  if (!ctx) redirect('/login');

  let agents: AgentWithUsage[] = [];
  let loadError: string | null = null;
  try {
    // Os limites REAIS vêm da tabela provider_limits (migração 006) e
    // são anexados aqui — a página é um server component e NÃO passa
    // pela rota GET /api/agents (que já anexava). Sem este passo, o
    // `limit` chegava undefined ao ApisManager e o cartão mostrava
    // "desconhecido" mesmo com as 4 linhas no banco (visto em 11/12/2026:
    // Groq 120b/20b e OpenRouter com as chaves batendo exatamente).
    const [list, usage, limits] = await Promise.all([
      listAgents(ctx.supabase),
      todayUsageByAgent(ctx.supabase, ctx.user.id),
      listProviderLimits(ctx.supabase),
    ]);
    agents = attachTodayUsage(list, usage).map((a) => ({
      ...a,
      limit: findProviderLimit(limits, a.providerKind, a.modelName, a.baseUrl),
    }));
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Erro ao carregar agentes.';
  }

  return (
    <ApisManager
      initialAgents={agents}
      loadError={loadError}
      secretConfigured={isKeysSecretConfigured()}
    />
  );
}
