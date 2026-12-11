import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import {
  decryptApiKey,
  KeysSecretMissingError,
} from '@/lib/crypto/keys';
import {
  computeCostUsd,
  getAgentWithKey,
  recordUsageEvent,
  updateAgent,
} from '@/lib/agents/store';
import {
  errorCodeOf,
  invoke,
  translateErrorCode,
  type AgentConfig,
} from '@/lib/providers/adapters';

/**
 * Testa um agente com um prompt mínimo. Plano Hobby da Vercel: funções
 * serverless morrem aos 10 segundos, e um valor maior que o do plano pode
 * falhar o deploy — por isso maxDuration é 10. O teste é uma frase curta e
 * cabe nesse tempo; se o plano for Pro, dá para subir para 60.
 */
export const maxDuration = 10;

type RouteParams = { params: Promise<{ id: string }> };

function httpStatusFor(code: string): number {
  switch (code) {
    case 'auth':
      return 401;
    case 'model_not_found':
      return 404;
    case 'rate_limit':
      return 429;
    case 'secret_missing':
      return 503;
    case 'disabled':
      return 400;
    default:
      return 502;
  }
}

export async function POST(_req: NextRequest, { params }: RouteParams) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  const { id } = await params;

  const agent = await getAgentWithKey(ctx.supabase, id);
  if (!agent) {
    return NextResponse.json({ error: 'Agente não encontrado.' }, { status: 404 });
  }
  if (!agent.isEnabled) {
    return NextResponse.json(
      { ok: false, errorCode: 'disabled', error: translateErrorCode('disabled') },
      { status: 400 }
    );
  }

  let apiKey: string;
  try {
    apiKey = decryptApiKey(agent.apiKeyEnc);
  } catch (error) {
    if (error instanceof KeysSecretMissingError) {
      return NextResponse.json(
        { ok: false, errorCode: 'secret_missing', error: error.message },
        { status: 503 }
      );
    }
    return NextResponse.json(
      {
        ok: false,
        errorCode: 'provider',
        error: 'Não consegui ler a chave salva deste agente. Cadastre a chave de novo.',
      },
      { status: 500 }
    );
  }

  const config: AgentConfig = {
    id: agent.id,
    displayName: agent.displayName,
    providerKind: agent.providerKind,
    baseUrl: agent.baseUrl,
    modelName: agent.modelName,
    apiKey,
  };

  const startedAt = Date.now();
  try {
    const result = await invoke(config, {
      system: 'Você é um assistente. Responda apenas com a palavra OK.',
      messages: [{ role: 'user', content: 'Responda apenas OK.' }],
      // 1024 com pensamento mínimo: os modelos atuais pensam antes de
      // responder e o pensamento conta no limite de saída. Com 16 (e
      // depois 128) o limite acabava no pensamento e vinha erro genérico.
      maxOutputTokens: 1024,
      lowThinking: true,
    });
    const latencyMs = Date.now() - startedAt;
    const costUsd = computeCostUsd(
      result.usage.inputTokens,
      result.usage.outputTokens,
      agent.priceInPer1m,
      agent.priceOutPer1m
    );
    await recordUsageEvent(ctx.supabase, {
      ownerId: ctx.user.id,
      agentId: agent.id,
      agentName: agent.displayName,
      providerKind: agent.providerKind,
      modelName: agent.modelName,
      kind: 'teste',
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      costUsd,
      ok: true,
    });
    return NextResponse.json({
      ok: true,
      text: result.text.trim(),
      latencyMs,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      costUsd,
    });
  } catch (error) {
    const latencyMs = Date.now() - startedAt;
    const code = errorCodeOf(error);
    const providerDetail =
      error instanceof Error && error.message ? error.message.slice(0, 500) : '';
    await recordUsageEvent(ctx.supabase, {
      ownerId: ctx.user.id,
      agentId: agent.id,
      agentName: agent.displayName,
      providerKind: agent.providerKind,
      modelName: agent.modelName,
      kind: 'teste',
      inputTokens: 0,
      outputTokens: 0,
      costUsd: null,
      ok: false,
      errorCode: code,
      errorDetail: providerDetail,
    });
    if (error && typeof error === 'object' && 'retryAfterSeconds' in error) {
      const seconds = (error as { retryAfterSeconds: number }).retryAfterSeconds ?? 60;
      const until = new Date(Date.now() + seconds * 1000).toISOString();
      await updateAgent(ctx.supabase, agent.id, { cooldownUntil: until });
    }
    return NextResponse.json(
      {
        ok: false,
        errorCode: code,
        error: translateErrorCode(code),
        // Detalhe bruto do provedor (sem chaves) para diagnosticar na tela.
        errorDetail:
          error instanceof Error ? error.message.slice(0, 300) : undefined,
        latencyMs,
      },
      { status: httpStatusFor(code) }
    );
  }
}
