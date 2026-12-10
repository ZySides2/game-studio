/**
 * Presets de cadastro de API. Cada preset SÓ pré-preenche os campos: o
 * usuário sempre pode editar tudo, e o modelo é texto livre.
 *
 * Sugestões de modelo conferidas em 10/12/2026 nas documentações dos
 * provedores (modelos mudam com frequência — confira no painel do provedor
 * se o botão Testar disser que o modelo não existe). Nada aqui é preço nem
 * limite: preços são informados pelo usuário e o limite é por projeto do
 * provedor, não por chave.
 */
import type { ProviderKind } from '@/lib/providers/adapters';

export interface ApiPreset {
  key: string;
  label: string;
  providerKind: ProviderKind;
  baseUrl: string;
  modelSuggestion: string;
  modelHint: string;
}

export const API_PRESETS: ApiPreset[] = [
  {
    key: 'anthropic',
    label: 'Anthropic (Claude)',
    providerKind: 'anthropic',
    baseUrl: '',
    modelSuggestion: 'claude-sonnet-5-5',
    modelHint: 'Confira o nome atual em console.anthropic.com → Models.',
  },
  {
    key: 'google',
    label: 'Google Gemini',
    providerKind: 'google',
    baseUrl: '',
    modelSuggestion: 'gemini-3.7-flash',
    modelHint: 'Confira o nome atual no Google AI Studio → Models.',
  },
  {
    key: 'openai',
    label: 'OpenAI',
    providerKind: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    modelSuggestion: 'gpt-5.5',
    modelHint: 'Confira o nome atual em platform.openai.com → Models.',
  },
  {
    key: 'meta',
    label: 'Meta (Muse)',
    providerKind: 'openai_compatible',
    baseUrl: 'https://api.meta.ai/v1',
    // API da Meta (Model API): paga por token, sem plano grátis permanente.
    // muse-ember-1.1 é grátis até 15/12/2026; depois US$ 0,07/1M in.
    // muse-spark-1.3 (o modelo do Aiden): US$ 1,25 in / 4,25 out por 1M.
    // muse-wonder-1.0 (o mais forte): US$ 4 in / 20 out por 1M.
    modelSuggestion: 'muse-spark-1.3',
    modelHint: 'Pago por token. Ember 1.1 grátis até 15/12. Wonder é o mais forte (US$ 4/20 por 1M).',
  },
  {
    key: 'groq',
    label: 'Groq',
    providerKind: 'openai_compatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    // Grátis, sem cartão: só gpt-oss-120b, gpt-oss-20b e qwen3.8-27b
    // (Llama 3.3/4, Qwen3-32B e Kimi K2 saíram do grátis em ago/2026).
    // 30 req/min, 1.000 req/dia e 200 mil tokens/dia por modelo.
    modelSuggestion: 'openai/gpt-oss-120b',
    modelHint: 'Grátis: gpt-oss-120b, gpt-oss-20b ou qwen/qwen3.8-27b — mesma chave, vários agentes.',
  },
  {
    key: 'deepseek',
    label: 'DeepSeek',
    providerKind: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    modelSuggestion: 'deepseek-chat',
    modelHint: 'Confira o nome atual em platform.deepseek.com → Models.',
  },
  {
    key: 'openrouter',
    label: 'OpenRouter',
    providerKind: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    // Roteador gratuito: escolhe um modelo :free disponível. Os modelos
    // grátis giram rápido; o limite é 50 req/dia sem créditos comprados.
    modelSuggestion: 'openrouter/free',
    modelHint: 'Grátis: qualquer modelo com :free no final. Veja a lista em openrouter.ai → Models.',
  },
  {
    key: 'sambanova',
    label: 'SambaNova',
    providerKind: 'openai_compatible',
    baseUrl: 'https://api.sambanova.ai/v1',
    // Grátis, sem cartão, mas só 20 req/dia no total (200 mil tokens/dia).
    // DeepSeek-V3.1 e Llama-3.3-70B saíram do SambaCloud em nov/2026;
    // a própria SambaNova indica GLM-5.3 como substituto do V3.1.
    modelSuggestion: 'GLM-5.3',
    modelHint: 'Grátis: GLM-5.3, gpt-oss-120b, MiniMax-M3.1-Flash ou gemma-4-31B-it. Limite: 20 req/dia.',
  },
  {
    key: 'nvidia',
    label: 'NVIDIA NIM',
    providerKind: 'openai_compatible',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    // Endpoints grátis de avaliação em build.nvidia.com (sem cartão,
    // verificação por telefone). Limites variam por modelo e carga.
    modelSuggestion: 'meta/llama-3.3-70b-instruct',
    modelHint: 'Grátis (avaliação): meta/llama-3.3-70b-instruct. Chave em build.nvidia.com → Get API Key.',
  },
  {
    key: 'cohere',
    label: 'Cohere',
    providerKind: 'openai_compatible',
    baseUrl: 'https://api.cohere.com/compatibility/v1',
    // Chave Trial grátis, sem cartão e sem expiração: 1.000 chamadas/mês
    // no total, 20 req/min. Só para avaliação (não comercial).
    // north-mini-code é um modelo de código com preço zero.
    modelSuggestion: 'north-mini-code-1-0',
    modelHint: 'Grátis (Trial): north-mini-code-1-0 (código) ou command-a-03-2025. Limite: 1.000 chamadas/mês.',
  },
  {
    key: 'mistral',
    label: 'Mistral',
    providerKind: 'openai_compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    // PAGO: desde dez/2026 o modo Free da Mistral não inclui uso da API
    // (HTTP 402, código 2314). Para usar: créditos pré-pagos (pay-as-you-go)
    // ou plano Pro/Team. Modelo base: mistral-small-latest; maior:
    // mistral-large-latest (hoje Large 4); código: codestral-latest.
    modelSuggestion: 'mistral-small-latest',
    modelHint: 'Pago: precisa de créditos pré-pagos. Base: mistral-small-latest. Maior: mistral-large-latest.',
  },
  {
    key: 'xai',
    label: 'xAI (Grok)',
    providerKind: 'openai_compatible',
    baseUrl: 'https://api.x.ai/v1',
    modelSuggestion: 'grok-4-1-fast-reasoning',
    modelHint: 'Confira o nome atual em console.x.ai → Models.',
  },
  {
    key: 'custom',
    label: 'Personalizado (compatível com OpenAI)',
    providerKind: 'openai_compatible',
    baseUrl: '',
    modelSuggestion: '',
    modelHint: 'Digite a URL base e o nome exato do modelo do provedor.',
  },
];

export function providerLabel(providerKind: ProviderKind, baseUrl: string | null): string {
  if (providerKind === 'anthropic') return 'Anthropic';
  if (providerKind === 'google') return 'Google Gemini';
  if (!baseUrl) return 'OpenAI-compatível';
  try {
    return new URL(baseUrl).hostname.replace(/^api\./, '');
  } catch {
    return 'OpenAI-compatível';
  }
}
