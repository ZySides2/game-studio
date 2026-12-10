import { redirect } from 'next/navigation';
import { getUserClient } from '@/lib/auth/server';
import {
  attachTodayUsage,
  listAgents,
  todayUsageByAgent,
  type AgentWithUsage,
} from '@/lib/agents/store';
import { listPapoMessages, type ChatMessageRow } from '@/lib/chat/store';
import { PapoChat } from '@/components/PapoChat';

export const dynamic = 'force-dynamic';

export default async function PapoPage() {
  const ctx = await getUserClient();
  if (!ctx) redirect('/login');

  let messages: ChatMessageRow[] = [];
  let agents: AgentWithUsage[] = [];
  let loadError: string | null = null;
  try {
    const [list, usage, history] = await Promise.all([
      listAgents(ctx.supabase),
      todayUsageByAgent(ctx.supabase, ctx.user.id),
      listPapoMessages(ctx.supabase, ctx.user.id, 50),
    ]);
    agents = attachTodayUsage(list, usage);
    messages = history;
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Erro ao carregar o papo.';
  }

  if (loadError) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 px-4 pb-28 pt-6">
        <header>
          <h1 className="font-display text-2xl font-bold tracking-wide">Papo</h1>
          <p className="mt-1 text-sm text-muted">
            Converse com as IAs como amigos, sem falar de projeto.
          </p>
        </header>
        <p className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
          {loadError}
        </p>
      </main>
    );
  }

  return <PapoChat initialMessages={messages} initialAgents={agents} />;
}
