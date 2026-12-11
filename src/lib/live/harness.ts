/**
 * Decisão do harness (Fase 4, briefing seção 8.3) — roda no servidor.
 *
 * O cliente executa o teste no iframe sandbox e envia o relatório para
 * `POST /api/harness`; aqui o servidor decide aprovar/reprovar.
 *
 * - Falha do JOGO (`game_runtime` / `game_assertion`) soma `attemptCount`:
 *   1ª falha → outro agente assume; 2ª → abordagem diferente
 *   (`requireStrategyChange`); 3ª → tarefa pausa e chama a usuária.
 * - Falha do HARNESS soma `harnessFailureCount` à parte (limite 2) e não
 *   pune o agente: a tarefa fica em `validating` para o cliente testar
 *   de novo.
 * - Input sem resposta veta o turno quando os critérios de aceitação da
 *   tarefa pedem input (teclado/setas).
 */
import { selectNextAvailableAgent, type AgentContext } from '@/lib/state-machine/task-state-machine';
import { designateQualityNext } from '@/lib/live/failure-class';
import {
  selectQualitySuccessor,
  type CapacityEntry,
} from '@/lib/live/capacity-rank';
import { LOOP_CRITERIA_RE } from '@/lib/harness/bundler';
import type { StudioProjectState } from '@/lib/types';
import type { EquipeTag } from '@/lib/chat/project';

export type HarnessFailureSource = 'none' | 'game_runtime' | 'game_assertion' | 'harness_error';

export interface HarnessReportInput {
  checkpointId: string;
  operationId?: string | null;
  nonce?: string | null;
  passed: boolean;
  failureSource: HarnessFailureSource;
  fps: number | null;
  logs: string[];
  /** undefined = cliente antigo, sem o teste de input. */
  inputResponsive?: boolean;
  inputDetail?: string | null;
  coverDataUrl?: string | null;
  /**
   * Entradas de capacidade (Fase 1, item 2), carregadas pela rota
   * /api/harness de ai_agents + provider_limits. Ausente = sem dados:
   * o sucessor volta ao seletor antigo (menor % do dia).
   */
  capacityEntries?: CapacityEntry[];
  /**
   * Agentes indisponíveis no ai_agents FRESCO (Fase 1, item 3): o estado
   * do projeto é um snapshot do último turno — um agente pausado ou
   * posto em cooldown depois disso ainda pareceria disponível aqui.
   * A rota carrega ai_agents e passa os indisponíveis; sem eles, o
   * bastão podia ir para um agente pausado (o turno seguinte corrigia,
   * mas a Equipe dizia "X assume" e outro agente rodava de fato).
   */
  unavailableAgentIds?: string[];
}

export interface HarnessDecision {
  state: StudioProjectState;
  message: string;
  equipe: { agentId: string | null; authorName: string; content: string; tag: EquipeTag }[];
  pedidos: string | null;
  /** Cliente deve rodar o teste de novo (falha do harness, sem punir o agente). */
  retry: boolean;
  /** Capa aprovada para gravar em `cover_data_url` (só quando aprovado). */
  coverDataUrl: string | null;
}

const INPUT_CRITERIA_RE = /input|tecla|teclado|arrow|seta|\bkey\b|wasd/i;
const MAX_COVER_CHARS = 200_000;

function contextsFromState(
  state: StudioProjectState,
  unavailableAgentIds: string[] = []
): AgentContext[] {
  const now = new Date();
  const unavailable = new Set(unavailableAgentIds);
  return state.agents
    .filter((a) => a.isEnabled)
    .filter((a) => !unavailable.has(a.id))
    .map((a) => ({
      id: a.id,
      isEnabled: a.isEnabled,
      capabilities: a.capabilities.length > 0 ? a.capabilities : ['code', 'planning', 'chat'],
      status: a.status,
      tokensUsed: a.tokensUsed,
      reservedTokens: a.reservedTokens,
      dailyLimit: a.dailyLimit,
      cooldownUntil: a.cooldownUntil ? new Date(a.cooldownUntil) : null,
      lastDispatchedAt: a.lastDispatchedAt ? new Date(a.lastDispatchedAt) : null,
    }));
}

function validCover(dataUrl: string | null | undefined): string | null {
  if (!dataUrl) return null;
  if (!dataUrl.startsWith('data:image/jpeg;base64,')) return null;
  if (dataUrl.length > MAX_COVER_CHARS) return null;
  return dataUrl;
}

/**
 * Erro exato do relatório do harness, para o retry de qualidade (Fase 1,
 * item 1): as linhas de erro dos logs (máx. 3, ~600 caracteres) — o mesmo
 * padrão de `lastFailureDetail` no turno, mas aqui o checkpoint ainda não
 * foi atualizado no estado, então o detalhe vem do relatório direto.
 */
function qualityErrorFromReport(
  failureSource: HarnessFailureSource,
  logs: string[]
): string {
  const isErrorLine = (l: string) =>
    /uncaught|typeerror|referenceerror|syntaxerror|rangeerror|veto|error/i.test(l);
  const picked = logs.filter(isErrorLine).slice(0, 3);
  const shown = picked.length > 0 ? picked : logs.slice(0, 2);
  const detail = shown.join(' | ').slice(0, 600);
  return detail ? `${failureSource}: ${detail}` : failureSource;
}

export function decideHarness(
  state: StudioProjectState,
  input: HarnessReportInput
): HarnessDecision {
  const now = new Date().toISOString();
  const checkpoint = state.checkpoints.find((c) => c.id === input.checkpointId);
  if (!checkpoint) {
    return {
      state,
      message: 'Checkpoint não encontrado — o turno pode já ter sido desfeito.',
      equipe: [],
      pedidos: null,
      retry: false,
      coverDataUrl: null,
    };
  }
  const task = state.tasks.find((t) => t.id === checkpoint.taskId);
  if (!task) {
    return {
      state,
      message: 'Tarefa do checkpoint não encontrada.',
      equipe: [],
      pedidos: null,
      retry: false,
      coverDataUrl: null,
    };
  }
  if (task.status !== 'validating' || checkpoint.status !== 'ready_for_validation') {
    return {
      state,
      message: 'Este turno já foi decidido (a tarefa não está mais aguardando teste).',
      equipe: [],
      pedidos: null,
      retry: false,
      coverDataUrl: null,
    };
  }

  let passed = input.passed;
  let failureSource = input.failureSource;
  const logs = [...input.logs];
  // Veto de input: o jogo não respondeu às teclas e a tarefa pedia input.
  if (
    input.inputResponsive === false &&
    INPUT_CRITERIA_RE.test(task.acceptanceCriteria.join(' '))
  ) {
    passed = false;
    failureSource = 'game_assertion';
    logs.push(
      `[HARNESS VETO] Input sem resposta: ${input.inputDetail ?? 'nenhuma mudança de estado ou de pixels após as teclas'} (a tarefa pedia input).`
    );
  }
  // Veto de frames (cliente antigo em cache): o cliente veta 0 frames mesmo
  // quando a tarefa não pede loop (ex.: esqueleto). O servidor ignora esse
  // veto quando os critérios não pedem jogabilidade — mesma ideia do veto
  // de input acima. O cliente novo já não veta nesse caso.
  if (
    !passed &&
    failureSource === 'game_assertion' &&
    logs.some((l) => l.includes('Game loop lento ou travado')) &&
    !LOOP_CRITERIA_RE.test(task.acceptanceCriteria.join(' '))
  ) {
    passed = true;
    failureSource = 'none';
    logs.push(
      '[HARNESS] Veto de frames ignorado: a tarefa não pede loop/jogabilidade.'
    );
  }

  const agentName =
    state.agents.find((a) => a.id === checkpoint.agentId)?.displayName ?? checkpoint.agentId;
  const runId = `run_${checkpoint.operationId.slice(0, 8)}`;

  const withTestResult = (
    s: StudioProjectState,
    status: 'completed' | 'failed' | 'ready_for_validation'
  ): StudioProjectState => ({
    ...s,
    checkpoints: s.checkpoints.map((c) =>
      c.id === checkpoint.id
        ? {
            ...c,
            status,
            payload: {
              ...c.payload,
              test_result: {
                executed: true,
                passed,
                failure_source: failureSource,
                harness_run_id: runId,
                nonce: input.nonce ?? null,
                project_snapshot_hash: null,
                tested_files: c.payload.test_result.tested_files,
                fps_measured: input.fps,
                logs,
              },
            },
          }
        : c
    ),
  });

  if (passed) {
    const nextTasks = state.tasks.map((t) =>
      t.id === task.id ? { ...t, status: 'completed' as const, requireStrategyChange: false } : t
    );
    const allDone = nextTasks.every((t) => t.status === 'completed');
    const nextState = withTestResult(
      {
        ...state,
        status: allDone ? 'completed' : 'active',
        activeAgentId: null,
        activeTaskId: null,
        activeOperationId: null,
        tasks: nextTasks,
        events: [
          {
            id: `evt-${crypto.randomUUID()}`,
            taskId: task.id,
            agentId: checkpoint.agentId,
            actorType: 'harness' as const,
            layer: 'raw' as const,
            eventType: 'harness_approved',
            summary: `Teste aprovado para “${task.title}” (${input.fps ?? '?'} FPS).`,
            createdAt: now,
          },
          ...state.events,
        ],
      },
      'completed'
    );
    return {
      state: nextState,
      message: allDone
        ? `Tarefa “${task.title}” aprovada no teste! Todas as tarefas concluídas.`
        : `Tarefa “${task.title}” aprovada no teste! Toque em Executar para a próxima.`,
      equipe: [
        {
          agentId: checkpoint.agentId,
          authorName: agentName,
          content: `${agentName} concluiu “${task.title}” — teste aprovado (${input.fps ?? '?'} FPS).`,
          tag: 'concluida',
        },
      ],
      pedidos: null,
      retry: false,
      coverDataUrl: validCover(input.coverDataUrl),
    };
  }

  // Falha de infraestrutura do harness: não pune o agente.
  if (failureSource === 'harness_error') {
    const harnessFailureCount = task.harnessFailureCount + 1;
    if (harnessFailureCount >= task.maxHarnessFailures) {
      const nextState = withTestResult(
        {
          ...state,
          activeAgentId: null,
          activeTaskId: null,
          activeOperationId: null,
          tasks: state.tasks.map((t) =>
            t.id === task.id
              ? { ...t, harnessFailureCount, status: 'blocked_user' as const }
              : t
          ),
          events: [
            {
              id: `evt-${crypto.randomUUID()}`,
              taskId: task.id,
              agentId: checkpoint.agentId,
              actorType: 'harness' as const,
              layer: 'raw' as const,
              eventType: 'harness_repeated_failure',
              summary: `O teste do navegador falhou ${harnessFailureCount}x seguidas na tarefa “${task.title}”. Aguardando a usuária.`,
              createdAt: now,
            },
            ...state.events,
          ],
        },
        'failed'
      );
      return {
        state: nextState,
        message: 'O teste do navegador falhou várias vezes. Veja o chat de Pedidos.',
        equipe: [
          {
            agentId: checkpoint.agentId,
            authorName: agentName,
            content: `O teste do navegador falhou ${harnessFailureCount}x seguidas na tarefa “${task.title}” (falha do harness, não do jogo). Aguardando a usuária decidir.`,
            tag: 'teste_falhou',
          },
        ],
        pedidos:
          `O teste do navegador falhou ${harnessFailureCount}x seguidas na tarefa “${task.title}” — parece um problema no teste, não no jogo. Quer que eu tente rodar o teste de novo ou prefere ver o preview e me dizer o que está errado?`,
        retry: false,
        coverDataUrl: null,
      };
    }
    const nextState = withTestResult(
      {
        ...state,
        tasks: state.tasks.map((t) =>
          t.id === task.id ? { ...t, harnessFailureCount } : t
        ),
        events: [
          {
            id: `evt-${crypto.randomUUID()}`,
            taskId: task.id,
            agentId: checkpoint.agentId,
            actorType: 'harness' as const,
            layer: 'raw' as const,
            eventType: 'harness_error_retry',
            summary: `Falha do harness na tarefa “${task.title}” (${harnessFailureCount}/${task.maxHarnessFailures}). Testando de novo, sem punir o agente.`,
            createdAt: now,
          },
          ...state.events,
        ],
      },
      // O checkpoint continua pronto para validação: o próximo relatório
      // decide esta mesma tarefa.
      'ready_for_validation'
    );
    return {
      state: nextState,
      message: 'Falha no teste do navegador (não foi o jogo). Testando de novo…',
      equipe: [
        {
          agentId: checkpoint.agentId,
          authorName: agentName,
          content: `O teste do navegador falhou na tarefa “${task.title}” (falha do harness, não do jogo). Testando de novo — ${agentName} não foi punido.`,
          tag: 'teste_falhou',
        },
      ],
      pedidos: null,
      retry: true,
      coverDataUrl: null,
    };
  }

  // Falha real do código do jogo — QUALIDADE (Fase 1, item 1): o MESMO
  // agente tenta de novo uma vez com o erro exato. Só depois sobe para o
  // próximo. O erro exato vem dos logs deste relatório (o checkpoint
  // ainda não foi atualizado no estado, então `lastFailureDetail` não o
  // veria aqui).
  const attemptCount = task.attemptCount + 1;
  const contexts = contextsFromState(state, input.unavailableAgentIds ?? []);
  const blocked = attemptCount >= task.maxAttempts;
  const requireStrategyChange = !blocked && attemptCount >= 2;
  // Fase 1, item 2: o sucessor da falha de qualidade repetida sobe por
  // capacidade (a rota passa as entradas; sem elas, o seletor antigo).
  const successorCtx = blocked
    ? null
    : selectQualitySuccessor(
        contexts,
        task.requiredCapabilities,
        input.capacityEntries ?? [],
        checkpoint.agentId,
        new Date()
      );
  const successor = successorCtx
    ? state.agents.find((a) => a.id === successorCtx.id)
    : null;
  const qualityErrorDetail = qualityErrorFromReport(failureSource, logs);
  const qualityDesignation = blocked
    ? null
    : designateQualityNext(
        contexts,
        task.requiredCapabilities,
        task,
        checkpoint.agentId,
        qualityErrorDetail,
        successor?.id ?? null,
        new Date()
      );
  const retrySameAgent = qualityDesignation?.retrySameAgent === true;
  const designatedAgentId = blocked
    ? null
    : (qualityDesignation?.designatedAgentId ?? null);
  const designatedAgent = designatedAgentId
    ? state.agents.find((a) => a.id === designatedAgentId)
    : null;
  const nextState = withTestResult(
    {
      ...state,
      activeAgentId: null,
      activeTaskId: null,
      activeOperationId: null,
      tasks: state.tasks.map((t) =>
        t.id === task.id
          ? {
              ...t,
              attemptCount,
              requireStrategyChange,
              lastFailureSource: failureSource,
              status: blocked
                ? ('blocked_user' as const)
                : designatedAgent
                  ? ('assigned' as const)
                  : ('pending' as const),
              assignedAgentId: designatedAgent?.id ?? null,
              qualityRetryUsed: blocked
                ? false
                : (qualityDesignation?.qualityRetryUsed ?? false),
              lastQualityError: blocked
                ? null
                : (qualityDesignation?.lastQualityError ?? null),
            }
          : t
      ),
      events: [
        {
          id: `evt-${crypto.randomUUID()}`,
          taskId: task.id,
          agentId: checkpoint.agentId,
          actorType: 'harness' as const,
          layer: 'raw' as const,
          eventType: 'harness_veto',
          summary: `Teste reprovou “${task.title}” (${failureSource}). Tentativa ${attemptCount}/${task.maxAttempts}.`,
          createdAt: now,
        },
        ...state.events,
      ],
    },
    'failed'
  );
  return {
    state: nextState,
    message: blocked
      ? `A tarefa “${task.title}” falhou no teste ${attemptCount}x. Veja o chat de Pedidos.`
      : retrySameAgent
        ? `O teste reprovou a tarefa “${task.title}” (${failureSource}). ${agentName} tenta de novo com o erro exato.`
        : `O teste reprovou a tarefa “${task.title}” (${failureSource}). ${designatedAgent ? `${designatedAgent.displayName} assume${requireStrategyChange ? ' com outra abordagem' : ''} — toque em Executar para continuar.` : 'Sem outro agente disponível.'}`,
    equipe: [
      {
        agentId: checkpoint.agentId,
        authorName: agentName,
        content: blocked
          ? `O teste reprovou “${task.title}” pela ${attemptCount}ª vez (${failureSource}). A tarefa pausou e aguarda a usuária.`
          : retrySameAgent
            ? `O teste reprovou “${task.title}” (${failureSource}). ${agentName} tenta de novo com o erro exato.`
            : `O teste reprovou “${task.title}” (${failureSource}). ${designatedAgent ? `${designatedAgent.displayName} assume${requireStrategyChange ? ' com outra abordagem' : ''}.` : 'Sem sucessor disponível.'}`,
        tag: requireStrategyChange ? 'estrategia' : 'teste_falhou',
      },
    ],
    pedidos: blocked
      ? `A tarefa “${task.title}” falhou no teste ${attemptCount}x seguidas (${failureSource}). Os arquivos estão salvos — quer que eu tente outra abordagem, simplifique a tarefa ou veja o preview comigo?`
      : null,
    retry: false,
    coverDataUrl: null,
  };
}
