import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { decryptApiKey, encryptApiKey, isKeysSecretConfigured, keyLast4, KeysSecretMissingError } from '@/lib/crypto/keys';
import {
  deleteAgent,
  getAgentWithKey,
  updateAgent,
} from '@/lib/agents/store';
import { parseAgentForm } from '@/lib/agents/validate';

type RouteParams = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, { params }: RouteParams) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  const { id } = await params;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }

  const parsed = parseAgentForm(body, { partial: true });
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const form = parsed.form;

  // Trocar a chave exige o segredo configurado; os outros campos, não.
  if (form.apiKey) {
    if (!isKeysSecretConfigured()) {
      return NextResponse.json(
        {
          error:
            'Falta configurar KEYS_ENCRYPTION_SECRET na Vercel. Sem ele não dá para trocar a chave.',
        },
        { status: 503 }
      );
    }
  }

  try {
    const existing = await getAgentWithKey(ctx.supabase, id);
    if (!existing) {
      return NextResponse.json({ error: 'Agente não encontrado.' }, { status: 404 });
    }
    // Se o provedor mudou para openai_compatible sem URL base, usa a antiga.
    const nextProviderKind = form.providerKind ?? existing.providerKind;
    const nextBaseUrl = form.baseUrl !== undefined ? form.baseUrl : existing.baseUrl;
    if (nextProviderKind === 'openai_compatible' && !nextBaseUrl) {
      return NextResponse.json(
        { error: 'Informe a URL base do provedor.' },
        { status: 400 }
      );
    }
    const agent = await updateAgent(ctx.supabase, id, {
      displayName: form.displayName,
      providerKind: form.providerKind,
      // Anthropic e Google não usam base_url: limpa a antiga ao trocar de provedor.
      baseUrl:
        form.providerKind === 'anthropic' || form.providerKind === 'google'
          ? null
          : form.baseUrl,
      modelName: form.modelName,
      apiKeyEnc: form.apiKey ? encryptApiKey(form.apiKey) : undefined,
      keyLast4: form.apiKey ? keyLast4(form.apiKey) : undefined,
      capabilities: form.capabilities,
      dailyTokenLimit: form.dailyTokenLimit,
      priceInPer1m: form.priceInPer1m,
      priceOutPer1m: form.priceOutPer1m,
      priority: form.priority,
      isEnabled: form.isEnabled,
    });
    if (!agent) {
      return NextResponse.json({ error: 'Agente não encontrado.' }, { status: 404 });
    }
    return NextResponse.json({ agent });
  } catch (error) {
    if (error instanceof KeysSecretMissingError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao atualizar agente.' },
      { status: 500 }
    );
  }
}

export async function DELETE(_req: NextRequest, { params }: RouteParams) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  const { id } = await params;
  try {
    const existing = await getAgentWithKey(ctx.supabase, id);
    if (!existing) {
      return NextResponse.json({ error: 'Agente não encontrado.' }, { status: 404 });
    }
    await deleteAgent(ctx.supabase, id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao apagar agente.' },
      { status: 500 }
    );
  }
}
