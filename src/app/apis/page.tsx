import { redirect } from 'next/navigation';
import { getUserClient } from '@/lib/auth/server';
import { isKeysSecretConfigured } from '@/lib/crypto/keys';
import {
  attachTodayUsage,
  listAgents,
  todayUsageByAgent,
  type AgentWithUsage,
} from '@/lib/agents/store';
import { ApisManager } from '@/components/ApisManager';

export const dynamic = 'force-dynamic';

export default async function ApisPage() {
  const ctx = await getUserClient();
  if (!ctx) redirect('/login');

  let agents: AgentWithUsage[] = [];
  let loadError: string | null = null;
  try {
    const [list, usage] = await Promise.all([
      listAgents(ctx.supabase),
      todayUsageByAgent(ctx.supabase, ctx.user.id),
    ]);
    agents = attachTodayUsage(list, usage);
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
