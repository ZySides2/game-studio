/**
 * Classificação de falhas (Fase 1, item 1 — "ESTABILIZAR O MOTOR").
 *
 * A batata quente: o passa-bastão foi feito para limite/queda e hoje
 * dispara também em falha de QUALIDADE — a falha vai para outro modelo
 * pequeno, que erra igual, e rola de mão em mão (provado em turn.ts e
 * harness.ts: os três ramos usam `selectNextAvailableAgent` excluindo o
 * agente que falhou, sem olhar a natureza da falha; a única bifurcação
 * era o que queimava tentativa, não para quem o bastão ia).
 *
 * Dois tipos, com destinos diferentes:
 * - INDISPONIBILIDADE (429, 413, 5xx, timeout, no_credits, auth,
 *   model_not_found, falha de conexão): passa o bastão — o agente não
 *   tem culpa e outro pode conseguir.
 * - QUALIDADE (JSON inválido, schema rejeitado, harness reprova, check
 *   falha): o MESMO agente tenta de novo UMA vez, com o erro exato e o
 *   resumo do que ele mesmo tentou. Só depois sobe para o próximo
 *   (item 2: subida por capacidade).
 *
 * Puro — testável. Os dois lados (Vercel e Edge) usam este mesmo arquivo
 * (espelho em `_shared/failure-class.ts`; só os imports mudam).
 */
import { selectNextAvailableAgent, type AgentContext } from '@/lib/state-machine/task-state-machine';
import type { ProjectTask } from '@/lib/types';

export type FailureKind = 'unavailable' | 'quality';

/**
 * Classifica um código de erro do provedor (o que `errorCodeOf` devolve).
 * - `provider_400` é QUALIDADE: no Groq, 10/10 dos 400s das últimas 14h
 *   foram `json_validate_failed` — o servidor rejeitou o JSON gerado
 *   contra o schema (structured output), não uma queda do provedor.
 *   Repetir igual falha igual (a "Spawn and Manage Enemies" falhou 3x
 *   com o mesmo erro); o retry muda o pedido (erro exato no prompt) e,
 *   se falhar de novo, a subida por capacidade muda o modelo.
 * - `provider` (sem status) é INDISPONIBILIDADE: falha de conexão do
 *   `fetch`, `base_url` ausente ou provedor não suportado — 0 tokens.
 *   (Atenção: o caminho de checkpoint inválido também gravava 'provider'
 *   com tokens reais — isso é qualidade, mas o código gravado muda no
 *   item 4 para 'invalid_response'; aqui o ramo já é qualidade por
 *   construção, sem passar por este classificador.)
 * - Código desconhecido: trata como indisponibilidade (não queima o
 *   retry de qualidade à toa).
 */
export function classifyProviderErrorCode(code: string): FailureKind {
  switch (code) {
    case 'invalid_response':
    case 'provider_400':
      return 'quality';
    case 'rate_limit':
    case 'provider_413':
    case 'provider_500':
    case 'provider_502':
    case 'provider_503':
    case 'provider_504':
    case 'timeout':
    case 'no_credits':
    case 'auth':
    case 'model_not_found':
    case 'provider':
    default:
      return 'unavailable';
  }
}

/** Falha do harness: `harness_error` é infra do teste (nem um nem outro); o resto é qualidade do jogo. */
export function classifyHarnessFailure(
  source: 'none' | 'game_runtime' | 'game_assertion' | 'harness_error'
): FailureKind | 'harness' {
  if (source === 'harness_error') return 'harness';
  if (source === 'none') return 'unavailable';
  return 'quality';
}

/** Teto do erro exato guardado na tarefa para o prompt do retry. */
export const MAX_QUALITY_ERROR_CHARS = 600;

/** Corta o detalhe do erro no teto (nunca vazio: sem texto, devolve o rótulo). */
export function capQualityError(text: string, fallback = 'erro sem detalhe'): string {
  const t = (text ?? '').trim();
  if (!t) return fallback;
  return t.length > MAX_QUALITY_ERROR_CHARS
    ? t.slice(0, MAX_QUALITY_ERROR_CHARS)
    : t;
}

export interface QualityNextInput {
  /** A flag já estava ligada quando esta falha chegou? */
  qualityRetryUsed?: boolean;
  /** O agente que acabou de falhar. */
  failedAgentId: string;
  /** Erro exato desta falha (para o prompt do retry). */
  errorDetail: string;
  /** Sucessor escolhido pela subida por capacidade (item 2) ou pelo seletor normal. */
  successorId: string | null;
}

export interface QualityNext {
  /** true = o mesmo agente tenta de novo; false = sobe para o sucessor. */
  retrySameAgent: boolean;
  /** Agente designado para o próximo turno (o mesmo, o sucessor, ou null). */
  assignedAgentId: string | null;
  /** Novo valor da flag na tarefa. */
  qualityRetryUsed: boolean;
  /** Novo valor do erro exato na tarefa (null quando o episódio fecha). */
  lastQualityError: string | null;
}

/**
 * Decide o próximo passo de uma falha de QUALIDADE.
 * - Flag desligada: o MESMO agente tenta de novo (flag liga, erro exato
 *   guardado). O episódio de falha continua — a flag só desliga quando o
 *   turno dá certo, quando a falha é de indisponibilidade, ou na subida.
 * - Flag ligada: o retry já foi usado — SOBE para o sucessor (item 2) e
 *   a flag desliga (novo episódio; o sucessor tem direito ao próprio
 *   retry dele). Sem sucessor: ninguém designado (pending).
 * Puro — testável.
 */
export function decideQualityNext(input: QualityNextInput): QualityNext {
  if (!input.qualityRetryUsed) {
    return {
      retrySameAgent: true,
      assignedAgentId: input.failedAgentId,
      qualityRetryUsed: true,
      lastQualityError: capQualityError(input.errorDetail),
    };
  }
  return {
    retrySameAgent: false,
    assignedAgentId: input.successorId,
    qualityRetryUsed: false,
    lastQualityError: null,
  };
}

export interface QualityDesignation {
  retrySameAgent: boolean;
  designatedAgentId: string | null;
  qualityRetryUsed: boolean;
  lastQualityError: string | null;
}

/**
 * Designa o próximo agente de uma falha de QUALIDADE: retry do mesmo
 * agente (se a flag ainda não foi usada e ele continua disponível) ou
 * subida para o sucessor. Para indisponibilidade, não usar — o bastão
 * passa direto, sem retry.
 * O retry do mesmo agente só vale se ele continuar disponível (não
 * pausado, sem cooldown, com orçamento): se não estiver, sobe direto
 * para o sucessor SEM gastar o retry (a flag fica desligada, então o
 * sucessor tem direito ao próprio retry dele).
 * Puro — testável (a disponibilidade vem dos contextos passados).
 */
export function designateQualityNext(
  contexts: AgentContext[],
  requiredCapabilities: string[],
  task: ProjectTask,
  failedAgentId: string,
  errorDetail: string,
  successorId: string | null,
  now: Date
): QualityDesignation {
  const decision = decideQualityNext({
    qualityRetryUsed: task.qualityRetryUsed,
    failedAgentId,
    errorDetail,
    successorId,
  });
  if (!decision.retrySameAgent) {
    return {
      retrySameAgent: false,
      designatedAgentId: decision.assignedAgentId,
      qualityRetryUsed: decision.qualityRetryUsed,
      lastQualityError: decision.lastQualityError,
    };
  }
  const sameAvailable =
    selectNextAvailableAgent(
      contexts.filter((c) => c.id === failedAgentId),
      requiredCapabilities,
      null,
      now
    ) !== null;
  if (!sameAvailable) {
    return {
      retrySameAgent: false,
      designatedAgentId: successorId,
      qualityRetryUsed: false,
      lastQualityError: null,
    };
  }
  return {
    retrySameAgent: true,
    designatedAgentId: decision.assignedAgentId,
    qualityRetryUsed: decision.qualityRetryUsed,
    lastQualityError: decision.lastQualityError,
  };
}
