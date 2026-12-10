import { redirect } from 'next/navigation';
import { getUserClient } from '@/lib/auth/server';
import { getUsageStats, type UsageStats } from '@/lib/usage/stats';
import { UsoDashboard } from '@/components/UsoDashboard';

export const dynamic = 'force-dynamic';

export default async function UsoPage() {
  const ctx = await getUserClient();
  if (!ctx) redirect('/login');

  let data: UsageStats | null = null;
  let loadError: string | null = null;
  try {
    data = await getUsageStats(ctx.supabase, ctx.user.id, 'today');
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Erro ao carregar o uso.';
  }

  if (!data) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 px-4 pb-28 pt-6">
        <header>
          <h1 className="font-display text-2xl font-bold tracking-wide">Uso</h1>
          <p className="mt-1 text-sm text-muted">Quanto cada IA já trabalhou neste estúdio.</p>
        </header>
        <p className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
          {loadError ?? 'Erro ao carregar o uso.'}
        </p>
      </main>
    );
  }

  return <UsoDashboard initialData={data} />;
}
