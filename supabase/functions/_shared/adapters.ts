/**
 * Adaptadores dos provedores de IA (Anthropic, Google Gemini, OpenAI-compatível).
 *
 * Todas as chamadas ocorrem exclusivamente no servidor. Cada chamada usa a
 * chave do agente cadastrado (nunca chaves fixas em variáveis de ambiente
 * para os agentes novos). Nomes de modelo e preços NÃO são hardcodados aqui:
 * o modelo vem do cadastro do agente e o preço, quando informado pelo
 * usuário, fica na linha do agente no banco.
 *
 * Uso:
 *   const out = await invoke(agent, {
 *     system: '...',
 *     messages: [{ role: 'user', content: '...' }],
 *     maxOutputTokens: 1024,
 *   });
 *   // out = { text, usage: { inputTokens, outputTokens } }
 */

export type ProviderKind = 'anthropic' | 'google' | 'openai_compatible';

export interface AgentConfig {
  id: string;
  displayName: string;
  providerKind: ProviderKind;
  baseUrl?: string | null;
  modelName: string;
  apiKey: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface InvokeInput {
  system?: string;
  messages: ChatMessage[];
  maxOutputTokens?: number;
  /** Quando presente, o provedor é instruído a responder só com JSON. */
  jsonSchema?: unknown;
  /**
   * Só para o botão Testar: pedido trivial ("responda OK") não precisa de
   * raciocínio. Sem isso, os modelos que pensam por padrão (Gemini 3.x e
   * Claude Sonnet 5.5) gastam o limite de saída pensando e a resposta vem
   * vazia ou o provedor recusa com 400 — foi a causa do erro genérico.
   */
  lowThinking?: boolean;
  /**
   * Limite de tempo da chamada (ms). Sem ele, um provedor lento prende a
   * função até o limite da plataforma — e o cliente recebe um erro sem
   * detalhe. Com o limite, a falha é limpa (`timeout`) e o failover pode
   * tentar o próximo agente.
   *
   * Nas Edge Functions (Supabase, teto de 150s por chamada) o padrão é
   * 120s: tempo de sobra para até os provedores lentos terminarem um
   * turno, com folga para validar e gravar antes do teto.
   */
  timeoutMs?: number;
}

export interface InvokeResult {
  text: string;
  usage: { inputTokens: number; outputTokens: number };
  raw?: unknown;
}

/** O provedor demorou demais para responder (limite de `timeoutMs`). */
export class TimeoutError extends Error {}

/** Limite atingido (HTTP 429). `retryAfterSeconds` vem do provedor ou vale 60. */
export class RateLimitError extends Error {
  readonly retryAfterSeconds: number;
  constructor(message: string, retryAfterSeconds = 60) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Chave inválida, sem permissão ou sem acesso à API. */
export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

/** O modelo pedido não existe (ou foi aposentado) neste provedor. */
export class ModelNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelNotFoundError';
  }
}

/** Qualquer outro erro do provedor (inclui sem créditos e sobrecarga). */
export class ProviderError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
  }
}

/**
 * Lê o Retry-After da resposta 429 — segundos ("120"), data HTTP
 * ("Wed, 21 Oct 2015 07:28:00 GMT") ou retry-after-ms. Data no passado
 * ou valor inválido vira o padrão de 60s (não se martela o provedor).
 * Exportado para o cliente (dashboard) ler o header da rota também.
 * Fase 1, item 5: antes só lia segundos inteiros — data HTTP virava
 * NaN e caía no padrão, desperdiçando o atraso real do provedor.
 */
export function parseRetryAfter(res: Response): number {
  const raw = res.headers.get('retry-after');
  if (raw) {
    const seconds = Number.parseInt(raw, 10);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds, 3600);
    const dateMs = Date.parse(raw);
    if (Number.isFinite(dateMs)) {
      const diffSeconds = Math.ceil((dateMs - Date.now()) / 1000);
      if (diffSeconds > 0) return Math.min(diffSeconds, 3600);
    }
  }
  const ms = res.headers.get('retry-after-ms');
  if (ms) {
    const seconds = Math.ceil(Number.parseInt(ms, 10) / 1000);
    if (Number.isFinite(seconds) && seconds > 0) return Math.min(seconds, 3600);
  }
  return 60;
}

async function readBodyText(res: Response): Promise<string> {
  try {
    const text = await res.text();
    return text.slice(0, 500);
  } catch {
    return '';
  }
}

function mentionsModel(text: string): boolean {
  return /model/i.test(text);
}

/** Converte um erro lançado por `invoke` num código curto para gravar em `usage_events`. */
export function errorCodeOf(err: unknown): string {
  if (err instanceof TimeoutError) return 'timeout';
  if (err instanceof RateLimitError) return 'rate_limit';
  if (err instanceof AuthError) return 'auth';
  if (err instanceof ModelNotFoundError) return 'model_not_found';
  if (err instanceof ProviderError) {
    if (err.status === 402) return 'no_credits';
    if (err.status) return `provider_${err.status}`;
    return 'provider';
  }
  return 'provider';
}

/** Mensagem curta em pt-BR para cada código de erro (usada na tela). */
export function translateErrorCode(code: string): string {
  switch (code) {
    case 'rate_limit':
      return 'Limite atingido (429). Aguarde o cooldown terminar e tente de novo.';
    case 'auth':
      return 'Chave inválida ou sem permissão. Confira a chave cadastrada.';
    case 'model_not_found':
      return 'Modelo não encontrado. Confira o nome do modelo no painel do provedor.';
    case 'no_credits':
      return 'Sem créditos no provedor. Recarregue ou use outra chave.';
    case 'secret_missing':
      return 'Falta configurar KEYS_ENCRYPTION_SECRET como segredo da Edge Function.';
    case 'disabled':
      return 'Este agente está pausado. Retome para testar.';
    case 'timeout':
      return 'A resposta demorou demais. Tente de novo.';
    case 'provider_400':
      return 'O provedor recusou a resposta (HTTP 400 — o formato JSON não passou na validação dele).';
    case 'invalid_response':
      return 'A resposta veio num formato inválido. O agente tenta de novo com o erro exato.';
    case 'provider_401':
    case 'provider_403':
      return 'O provedor recusou a chave (HTTP 401/403). Confira a chave cadastrada.';
    case 'provider_404':
      return 'O provedor não encontrou o modelo (HTTP 404). Confira o nome do modelo.';
    case 'provider_500':
    case 'provider_502':
    case 'provider_503':
      return 'O provedor está instável no momento. Tente de novo em alguns minutos.';
    default:
      return 'O provedor devolveu um erro. Tente de novo em alguns instantes.';
  }
}

async function callAnthropic(agent: AgentConfig, input: InvokeInput): Promise<InvokeResult> {
  const system = input.system
    ? input.system + (input.jsonSchema ? ' Responda apenas com JSON válido.' : '')
    : undefined;
  let res: Response;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': agent.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: agent.modelName,
        max_tokens: input.maxOutputTokens ?? 4096,
        // Sonnet 5.5 pensa por padrão e o pensamento conta no max_tokens;
        // no teste, desliga o pensamento inicial (só ele aceita between_tools).
        ...(input.lowThinking && agent.modelName.includes('sonnet-5-5')
          ? { thinking: { type: 'between_tools' } }
          : {}),
        ...(system ? { system } : {}),
        messages: input.messages.map((m) => ({ role: m.role, content: m.content })),
      }),
    });
  } catch {
    throw new ProviderError('Falha de conexão com a Anthropic.');
  }

  if (res.status === 429) {
    throw new RateLimitError(
      `Limite atingido na Anthropic (agente ${agent.displayName}).`,
      parseRetryAfter(res)
    );
  }
  if (!res.ok) {
    const body = await readBodyText(res);
    let errType = '';
    let errMessage = '';
    try {
      const parsed = JSON.parse(body).error ?? {};
      errType = (parsed.type as string) ?? '';
      errMessage = (parsed.message as string) ?? '';
    } catch {
      /* corpo não é JSON; usa o status */
    }
    if (res.status === 401 || res.status === 403 || errType === 'authentication_error') {
      throw new AuthError('Chave da Anthropic inválida ou sem permissão.');
    }
    if (res.status === 404 || errType === 'not_found_error') {
      throw new ModelNotFoundError(
        `Modelo "${agent.modelName}" não encontrado na Anthropic.`
      );
    }
    // Saldo zerado volta como HTTP 400 ("credit balance is too low") e não
    // é problema de modelo nem de chave: mapeia para sem-créditos (402).
    if (/credit balance is too low/i.test(errMessage)) {
      throw new ProviderError(`Anthropic devolveu HTTP ${res.status}. ${body}`, 402);
    }
    throw new ProviderError(`Anthropic devolveu HTTP ${res.status}. ${body}`, res.status);
  }

  const data = await res.json();
  const text = Array.isArray(data.content)
    ? data.content
        .filter((b: { type?: string }) => b.type === 'text')
        .map((b: { text?: string }) => b.text ?? '')
        .join('')
    : '';
  return {
    text,
    usage: {
      inputTokens: data.usage?.input_tokens ?? 0,
      outputTokens: data.usage?.output_tokens ?? 0,
    },
    raw: data,
  };
}

async function callGoogle(agent: AgentConfig, input: InvokeInput): Promise<InvokeResult> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    agent.modelName
  )}:generateContent`;
  const contents = input.messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));
  const generationConfig: Record<string, unknown> = {};
  if (input.maxOutputTokens) generationConfig.maxOutputTokens = input.maxOutputTokens;
  // Gemini 3/4 pensa por padrão e o pensamento conta no maxOutputTokens;
  // no teste, usa o nível mínimo. Modelos 2.5 usam outro campo e não
  // aceitam thinkingLevel, por isso o filtro por geração.
  if (input.lowThinking && /^gemini-[34]/.test(agent.modelName)) {
    generationConfig.thinkingConfig = { thinkingLevel: 'LOW' };
  }
  if (input.jsonSchema) {
    generationConfig.responseMimeType = 'application/json';
    if (typeof input.jsonSchema === 'object' && input.jsonSchema !== null) {
      generationConfig.responseSchema = input.jsonSchema;
    }
  }
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': agent.apiKey },
      body: JSON.stringify({
        ...(input.system
          ? { systemInstruction: { parts: [{ text: input.system }] } }
          : {}),
        contents,
        generationConfig,
      }),
    });
  } catch {
    throw new ProviderError('Falha de conexão com o Google Gemini.');
  }

  if (res.status === 429) {
    throw new RateLimitError(
      `Limite atingido no Google Gemini (agente ${agent.displayName}).`,
      parseRetryAfter(res)
    );
  }
  if (!res.ok) {
    const body = await readBodyText(res);
    let errStatus = '';
    let errMessage = '';
    try {
      const parsed = JSON.parse(body).error ?? {};
      errStatus = (parsed.status as string) ?? '';
      errMessage = (parsed.message as string) ?? '';
    } catch {
      /* corpo não é JSON; usa o status */
    }
    if (errStatus === 'UNAUTHENTICATED' || /API key not valid/i.test(errMessage)) {
      throw new AuthError('Chave do Google Gemini inválida.');
    }
    if (errStatus === 'PERMISSION_DENIED') {
      throw new AuthError('Chave do Google Gemini sem permissão para este modelo.');
    }
    if (errStatus === 'NOT_FOUND' || res.status === 404) {
      throw new ModelNotFoundError(
        `Modelo "${agent.modelName}" não encontrado no Google Gemini.`
      );
    }
    throw new ProviderError(`Google Gemini devolveu HTTP ${res.status}. ${body}`, res.status);
  }

  const data = await res.json();
  const text = Array.isArray(data.candidates?.[0]?.content?.parts)
    ? data.candidates[0].content.parts.map((p: { text?: string }) => p.text ?? '').join('')
    : '';
  return {
    text,
    usage: {
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    },
    raw: data,
  };
}

/**
 * Structured outputs do Groq (console.groq.com/docs/structured-outputs):
 * gpt-oss-20b/120b e qwen3.8-27b aceitam response_format json_schema com
 * strict:false. O modo strict:true exige schema restrito (todos os campos
 * em required e additionalProperties:false), que os nossos schemas não
 * cumprem — por isso strict:false. Outros provedores OpenAI-compatíveis
 * continuam com json_object, o modo universal; mandar json_schema para
 * eles quebraria as chamadas.
 */
/**
 * Raciocínio do Groq (console.groq.com/docs/reasoning, verificado
 * 2026-12-11): gpt-oss-20b/120b e qwen3.8-27b aceitam `reasoning_effort`
 * low/medium/high; o padrão é medium. Sem ele, o `lowThinking` não fazia
 * nada no Groq — o modelo pensava com esforço médio e o pensamento
 * comia o teto de saída (foi o que quebrou os testes de turno com
 * resposta vazia em 6144 tokens). O gate é o mesmo do structured output:
 * só Groq + gpt-oss/qwen3.8 — valores fora do conjunto suportado são
 * rejeitados com 400, então nunca se manda para outro modelo/provedor.
 */
export function groqReasoningEffort(
  agent: AgentConfig,
  lowThinking: boolean
): 'low' | null {
  if (!lowThinking) return null;
  const base = (agent.baseUrl ?? '').toLowerCase();
  const model = agent.modelName.toLowerCase();
  const isGroq = base.includes('groq.com');
  const supportsReasoning = model.includes('gpt-oss') || model.includes('qwen3.8');
  return isGroq && supportsReasoning ? 'low' : null;
}

function groqStructuredOutput(
  agent: AgentConfig,
  schema: unknown
):
  | { type: 'json_schema'; json_schema: { name: string; strict: boolean; schema: unknown } }
  | { type: 'json_object' } {
  const base = (agent.baseUrl ?? '').toLowerCase();
  const model = agent.modelName.toLowerCase();
  const isGroq = base.includes('groq.com');
  const supportsSchema =
    model.includes('gpt-oss') || model.includes('qwen3.8');
  if (isGroq && supportsSchema) {
    return {
      type: 'json_schema',
      json_schema: { name: 'response', strict: false, schema },
    };
  }
  return { type: 'json_object' };
}

async function callOpenAiCompatible(
  agent: AgentConfig,
  input: InvokeInput
): Promise<InvokeResult> {
  const baseUrl = (agent.baseUrl ?? '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new ProviderError('Este agente não tem base_url configurada.');
  }
  const messages: { role: string; content: string }[] = [];
  if (input.system) messages.push({ role: 'system', content: input.system });
  for (const m of input.messages) messages.push({ role: m.role, content: m.content });
  // Fase 1, item 4: raciocínio mínimo no Groq (lowThinking fazia nada lá).
  const reasoningEffort = groqReasoningEffort(agent, input.lowThinking ?? false);
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${agent.apiKey}`,
      },
      body: JSON.stringify({
        model: agent.modelName,
        ...(input.maxOutputTokens ? { max_tokens: input.maxOutputTokens } : {}),
        ...(input.jsonSchema ? { response_format: groqStructuredOutput(agent, input.jsonSchema) } : {}),
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        messages,
      }),
    });
  } catch {
    throw new ProviderError('Falha de conexão com o provedor.');
  }

  if (res.status === 429) {
    // O corpo do 429 pode trazer o limite ("Rate limit reached ...") —
    // inclui um trecho na mensagem para o aprendizado de limites (turno)
    // poder extrair o número; a tela mostra a mensagem curta.
    const body429 = await readBodyText(res);
    const detail429 = body429 ? ` ${body429.slice(0, 300)}` : '';
    throw new RateLimitError(
      `Limite atingido no provedor (agente ${agent.displayName}).${detail429}`,
      parseRetryAfter(res)
    );
  }
  if (!res.ok) {
    const body = await readBodyText(res);
    let errMessage = '';
    let errCode = '';
    try {
      const parsed = JSON.parse(body).error ?? {};
      errMessage = (parsed.message as string) ?? '';
      errCode = (parsed.code as string) ?? '';
    } catch {
      /* corpo não é JSON; usa o status */
    }
    if (
      res.status === 401 ||
      errCode === 'invalid_api_key' ||
      /incorrect api key|invalid api key/i.test(errMessage)
    ) {
      throw new AuthError('Chave inválida ou sem permissão neste provedor.');
    }
    if (
      res.status === 404 ||
      errCode === 'model_not_found' ||
      (res.status === 400 && mentionsModel(errMessage))
    ) {
      throw new ModelNotFoundError(
        `Modelo "${agent.modelName}" não encontrado neste provedor.`
      );
    }
    if (res.status === 402) {
      throw new ProviderError('Sem créditos neste provedor.', 402);
    }
    throw new ProviderError(`Provedor devolveu HTTP ${res.status}. ${body}`, res.status);
  }

  const data = await res.json();
  const text = data.choices?.[0]?.message?.content ?? '';
  return {
    text: typeof text === 'string' ? text : '',
    usage: {
      inputTokens: data.usage?.prompt_tokens ?? 0,
      outputTokens: data.usage?.completion_tokens ?? 0,
    },
    raw: data,
  };
}

/**
 * Chama o provedor do agente e devolve o texto com os tokens REAIS da resposta.
 * Lança RateLimitError, AuthError, ModelNotFoundError ou ProviderError.
 */
export async function invoke(agent: AgentConfig, input: InvokeInput): Promise<InvokeResult> {
  // Padrão 120s (Edge Functions: teto de 150s por chamada). Na Vercel o
  // padrão era 8s por causa do teto de 10s do plano grátis — aqui o
  // provedor lento tem tempo de terminar em vez de ser cortado.
  const timeoutMs = input.timeoutMs ?? 120000;
  const run =
    agent.providerKind === 'anthropic'
      ? callAnthropic(agent, input)
      : agent.providerKind === 'google'
        ? callGoogle(agent, input)
        : agent.providerKind === 'openai_compatible'
          ? callOpenAiCompatible(agent, input)
          : Promise.reject(
              new ProviderError(`Provedor não suportado: ${agent.providerKind}`)
            );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new TimeoutError(`Provedor demorou mais de ${timeoutMs}ms.`)),
      timeoutMs
    );
  });
  try {
    return await Promise.race([run, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
