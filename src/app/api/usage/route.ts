import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { getUsageStats, USAGE_RANGES, type UsageRange } from '@/lib/usage/stats';

/** Uso real a partir de `usage_events` (Fase 3). GET /api/usage?range=today|7d|30d|all */
export async function GET(req: NextRequest) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });

  const rawRange = req.nextUrl.searchParams.get('range') ?? 'today';
  const range: UsageRange = (USAGE_RANGES as readonly string[]).includes(rawRange)
    ? (rawRange as UsageRange)
    : 'today';

  try {
    const stats = await getUsageStats(ctx.supabase, ctx.user.id, range);
    return NextResponse.json(stats);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao carregar o uso.' },
      { status: 500 }
    );
  }
}
