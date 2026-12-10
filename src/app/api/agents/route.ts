import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { encryptApiKey, isKeysSecretConfigured, keyLast4 } from '@/lib/crypto/keys';
import {
  createAgent,
  listAgents,
  todayUsageByAgent,
  type AgentPublic,
} from '@/lib/agents/store';
import { parseAgentForm } from '@/lib/agents/validate';

export interface AgentWithUsage extends AgentPublic {
  usedTodayTokens: number;
  usedTodayPct: number;
  status: 'available' | 'warning' | 'exhausted' | 'cooldown' | 'paused';
}

export async function GET() {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  try {
    const [agents, usage] = await Promise.all([
      listAgents(ctx.supabase),
      todayUsageByAgent(ctx.supabase, ctx.user.id),
    ]);
    const now = Date.now();
    const withUsage: AgentWithUsage[] = agents.map((agent) => {
      const usedTodayTokens = usage.get(agent.id) ?? 0;
      const usedTodayPct =
        agent.dailyTokenLimit > 0
          ? Number(((usedTodayTokens / agent.dailyTokenLimit) * 100).toFixed(1))
          : 0;
      const inCooldown =
        agent.cooldownUntil !== null && new Date(agent.cooldownUntil).getTime() > now;
      return {
        ...agent,
        usedTodayTokens,
        usedTodayPct,
        status: !agent.isEnabled
          ? 'paused'
          : inCooldown
            ? 'cooldown'
            : usedTodayPct >= 100
              ? 'exhausted'
              : usedTodayPct >= 85
                ? 'warning'
                : 'available',
      };
    });
    return NextResponse.json({
      agents: withUsage,
      secretConfigured: isKeysSecretConfigured(),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao listar agentes.' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }

  const parsed = parseAgentForm(body, { partial: false });
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const form = parsed.form;
  if (!form.displayName || !form.providerKind || !form.modelName) {
    return NextResponse.json(
      { error: 'Preencha nome, provedor e modelo.' },
      { status: 400 }
    );
  }
  if (!form.apiKey) {
    return NextResponse.json({ error: 'Cole a chave da API.' }, { status: 400 });
  }
  if (!isKeysSecretConfigured()) {
    return NextResponse.json(
      {
        error:
          'Falta configurar KEYS_ENCRYPTION_SECRET na Vercel. Sem ele não dá para guardar chaves de API.',
      },
      { status: 503 }
    );
  }

  try {
    const agent = await createAgent(ctx.supabase, ctx.user.id, {
      displayName: form.displayName,
      providerKind: form.providerKind,
      baseUrl: form.baseUrl ?? null,
      modelName: form.modelName,
      apiKeyEnc: encryptApiKey(form.apiKey),
      keyLast4: keyLast4(form.apiKey),
      capabilities: form.capabilities ?? [],
      dailyTokenLimit: form.dailyTokenLimit ?? 200000,
      priceInPer1m: form.priceInPer1m ?? null,
      priceOutPer1m: form.priceOutPer1m ?? null,
      priority: form.priority ?? 100,
    });
    return NextResponse.json({ agent });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao criar agente.' },
      { status: 500 }
    );
  }
}
