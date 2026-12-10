import { redirect } from 'next/navigation';
import { StudioDashboard } from '@/components/StudioDashboard';
import { AccountBar } from '@/components/AccountBar';
import { ProjectsHome } from '@/components/ProjectsHome';
import { getUserClient } from '@/lib/auth/server';
import { listProjects, type ProjectSummary } from '@/lib/projects/store';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const supabaseConfigured =
    !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Sem Supabase (demo aberto): mantém o comportamento antigo, sem salvar nada.
  if (!supabaseConfigured) {
    return <StudioDashboard />;
  }

  const ctx = await getUserClient();
  if (!ctx) redirect('/login');

  let projects: ProjectSummary[] = [];
  let loadError: string | null = null;
  try {
    projects = await listProjects(ctx.supabase);
  } catch (error) {
    loadError = error instanceof Error ? error.message : 'Erro ao carregar projetos.';
  }

  return (
    <>
      <AccountBar email={ctx.user.email ?? ''} />
      <ProjectsHome initialProjects={projects} loadError={loadError} />
    </>
  );
}
