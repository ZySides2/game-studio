/**
 * Edge Function `testar-chave` — equivalente ao POST /api/agents/[id]/test (Vercel).
 *
 * Testa um agente com um prompt mínimo ("responda OK") e devolve latência,
 * tokens e custo. O id do agente vem no corpo JSON (`{ agentId }`) — as
 * Edge Functions não têm parâmetro de rota como o Next.
 *
 * Na Vercel o teste cabia nos 10s; aqui o teto é 150s, então até os
 * provedores lentos conseguem responder sem o teste falhar por tempo.
 */
import { getEdgeUser } from '../_shared/auth.ts';
import { handleOptions, json, jsonError } from '../_shared/http.ts';
import { decryptApiKey, KeysSecretMissingError } from '../_shared/keys.ts';
import {
  computeCostUsd,
  getAgentWithKey,
  recordUsageEvent,
  updateAgent,
} from '../_shared/agents.ts';
import {
  errorCodeOf,
  invoke,
  translateErrorCode,
  type AgentConfig,
} from '../_shared/adapters.ts';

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

Deno.serve(async (req) => {
  const opt = handleOptions(req);
  if (opt) return opt;
  if (req.method !== 'POST') return jsonError('Método não permitido.', 405);

  const ctx = await getEdgeUser(req);
  if (!ctx) return jsonError('Faça login para continuar.', 401);

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonError('Corpo da requisição inválido.', 400);
  }
  const id = typeof body.agentId === 'string' ? body.agentId : '';
  if (!id) return jsonError('agentId é obrigatório.', 400);

  const agent = await getAgentWithKey(ctx.supabase, id);
  if (!agent) return jsonError('Agente não encontrado.', 404);
  if (!agent.isEnabled) {
    return json(
      { ok: false, errorCode: 'disabled', error: translateErrorCode('disabled') },
      400,
    );
  }

  let apiKey: string;
  try {
    apiKey = await decryptApiKey(agent.apiKeyEnc);
  } catch (error) {
    if (error instanceof KeysSecretMissingError) {
      return json(
        { ok: false, errorCode: 'secret_missing', error: error.message },
        503,
      );
    }
    return json(
      {
        ok: false,
        errorCode: 'provider',
        error: 'Não consegui ler a chave salva deste agente. Cadastre a chave de novo.',
      },
      500,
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
      agent.priceOutPer1m,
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
    return json({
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
    return json(
      {
        ok: false,
        errorCode: code,
        error: translateErrorCode(code),
        // Detalhe bruto do provedor (sem chaves) para diagnosticar na tela.
        errorDetail:
          error instanceof Error ? error.message.slice(0, 300) : undefined,
        latencyMs,
      },
      httpStatusFor(code),
    );
  }
});
