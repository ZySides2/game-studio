import { StudioDashboard } from '@/components/StudioDashboard';
import { AccountBar } from '@/components/AccountBar';
import { getCurrentUserEmail } from '@/lib/auth/server';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const email = await getCurrentUserEmail();
  return (
    <>
      {email && <AccountBar email={email} />}
      <StudioDashboard />
    </>
  );
}
