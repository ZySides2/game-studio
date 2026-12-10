import { notFound, redirect } from 'next/navigation';
import { StudioDashboard } from '@/components/StudioDashboard';
import { AccountBar } from '@/components/AccountBar';
import { getUserClient } from '@/lib/auth/server';
import { isValidProjectId, loadProject } from '@/lib/projects/store';
import { listAgents } from '@/lib/agents/store';

export const dynamic = 'force-dynamic';

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidProjectId(id)) notFound();

  const ctx = await getUserClient();
  if (!ctx) redirect('/login');

  const loaded = await loadProject(ctx.supabase, id);
  if (!loaded) notFound();

  const runtimeMode = process.env.STUDIO_RUNTIME_MODE === 'live' ? 'live' : 'demo';
  let hasAgents = false;
  try {
    hasAgents = (await listAgents(ctx.supabase)).length > 0;
  } catch {
    hasAgents = false;
  }

  return (
    <>
      <AccountBar email={ctx.user.email ?? ''} />
      <StudioDashboard
        projectId={id}
        initialState={loaded.state}
        runtimeMode={runtimeMode}
        hasAgents={hasAgents}
      />
    </>
  );
}
