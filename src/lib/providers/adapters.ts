/**
 * Adaptadores unificados para os provedores de IA (Anthropic, OpenAI, Google).
 * Todas as chamadas ocorrem exclusivamente no servidor, com reserva prévia de orçamento
 * e normalização de tokens/custo para o usage_ledger.
 */

export interface ProviderTurnInput {
  agentId: string;
  provider: string;
  modelName: string;
  systemPrompt: string;
  userPrompt: string;
  maxOutputTokens?: number;
}

export interface ProviderTurnOutput {
  rawText: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  costUsd: number;
  providerCallId: string;
}

const PRICING_PER_1M: Record<string, { input: number; output: number }> = {
  'claude-sonnet-4': { input: 3.0, output: 15.0 },
  'gpt-4.1': { input: 2.0, output: 8.0 },
  'gemini-2.5-pro': { input: 1.25, output: 10.0 },
};

export function estimateCostUsd(modelName: string, inputTokens: number, outputTokens: number): number {
  const rate = PRICING_PER_1M[modelName] ?? { input: 2.0, output: 8.0 };
  const cost = (inputTokens / 1_000_000) * rate.input + (outputTokens / 1_000_000) * rate.output;
  return Number(cost.toFixed(6));
}

export async function invokeProviderAdapter(input: ProviderTurnInput): Promise<ProviderTurnOutput> {
  const callId = `call_${crypto.randomUUID()}`;

  if (input.provider === 'anthropic') {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error('ANTHROPIC_API_KEY ausente no servidor');

    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: input.modelName,
        max_tokens: input.maxOutputTokens ?? 4096,
        system: input.systemPrompt,
        messages: [{ role: 'user', content: input.userPrompt }],
      }),
    });

    if (res.status === 429) {
      throw new ProviderRateLimitError(input.agentId, 60);
    }
    if (!res.ok) {
      throw new Error(`Anthropic HTTP ${res.status}: ${await res.text()}`);
    }

    const data = await res.json();
    const inputTokens = data.usage?.input_tokens ?? 0;
    const outputTokens = data.usage?.output_tokens ?? 0;
    const text = data.content?.[0]?.text ?? '';

    return {
      rawText: text,
      inputTokens,
      outputTokens,
      cachedTokens: data.usage?.cache_read_input_tokens ?? 0,
      costUsd: estimateCostUsd(input.modelName, inputTokens, outputTokens),
      providerCallId: data.id ?? callId,
    };
  }

  if (input.provider === 'openai') {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY ausente no servidor');

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: input.modelName,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: input.systemPrompt },
          { role: 'user', content: input.userPrompt },
        ],
      }),
    });

    if (res.status === 429) {
      throw new ProviderRateLimitError(input.agentId, 60);
    }
    if (!res.ok) {
      throw new Error(`OpenAI HTTP ${res.status}: ${await res.text()}`);
    }

    const data = await res.json();
    const inputTokens = data.usage?.prompt_tokens ?? 0;
    const outputTokens = data.usage?.completion_tokens ?? 0;
    const text = data.choices?.[0]?.message?.content ?? '';

    return {
      rawText: text,
      inputTokens,
      outputTokens,
      cachedTokens: data.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      costUsd: estimateCostUsd(input.modelName, inputTokens, outputTokens),
      providerCallId: data.id ?? callId,
    };
  }

  if (input.provider === 'google') {
    const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    if (!apiKey) throw new Error('GOOGLE_GENERATIVE_AI_API_KEY ausente no servidor');

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      input.modelName
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: input.systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: input.userPrompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
        },
      }),
    });

    if (res.status === 429) {
      throw new ProviderRateLimitError(input.agentId, 60);
    }
    if (!res.ok) {
      throw new Error(`Gemini HTTP ${res.status}: ${await res.text()}`);
    }

    const data = await res.json();
    const inputTokens = data.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens = data.usageMetadata?.candidatesTokenCount ?? 0;
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';

    return {
      rawText: text,
      inputTokens,
      outputTokens,
      cachedTokens: data.usageMetadata?.cachedContentTokenCount ?? 0,
      costUsd: estimateCostUsd(input.modelName, inputTokens, outputTokens),
      providerCallId: callId,
    };
  }

  throw new Error(`Provedor não suportado: ${input.provider}`);
}

export class ProviderRateLimitError extends Error {
  constructor(
    public readonly agentId: string,
    public readonly cooldownSeconds: number
  ) {
    super(`Rate limit 429 no agente ${agentId} (cooldown ${cooldownSeconds}s)`);
    this.name = 'ProviderRateLimitError';
  }
}
