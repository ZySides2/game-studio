import { notFound, redirect } from 'next/navigation';
import { StudioDashboard } from '@/components/StudioDashboard';
import { AccountBar } from '@/components/AccountBar';
import { getUserClient } from '@/lib/auth/server';
import { isValidProjectId, loadProject } from '@/lib/projects/store';

export const dynamic = 'force-dynamic';

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isValidProjectId(id)) notFound();

  const ctx = await getUserClient();
  if (!ctx) redirect('/login');

  const loaded = await loadProject(ctx.supabase, id);
  if (!loaded) notFound();

  return (
    <>
      <AccountBar email={ctx.user.email ?? ''} />
      <StudioDashboard projectId={id} initialState={loaded.state} />
    </>
  );
}
