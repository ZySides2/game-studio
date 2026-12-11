import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { encryptApiKey, isKeysSecretConfigured, keyLast4 } from '@/lib/crypto/keys';
import {
  attachTodayUsage,
  createAgent,
  listAgents,
  todayUsageByAgent,
} from '@/lib/agents/store';
import { findProviderLimit, listProviderLimits } from '@/lib/limits/store';
import { parseAgentForm } from '@/lib/agents/validate';

export async function GET() {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  try {
    const [agents, usage, limits] = await Promise.all([
      listAgents(ctx.supabase),
      todayUsageByAgent(ctx.supabase, ctx.user.id),
      listProviderLimits(ctx.supabase),
    ]);
    const withUsage = attachTodayUsage(agents, usage);
    return NextResponse.json({
      agents: withUsage.map((a) => ({
        ...a,
        limit: findProviderLimit(limits, a.providerKind, a.modelName, a.baseUrl),
      })),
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
