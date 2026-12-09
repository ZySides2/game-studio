export type TaskStatus =
  | 'pending'
  | 'assigned'
  | 'in_progress'
  | 'validating'
  | 'completed'
  | 'blocked_user'
  | 'failed';

export type AgentStatus =
  | 'available'
  | 'warning_85'
  | 'rate_limited_429'
  | 'budget_exhausted';

export type FailureSource =
  | 'none'
  | 'game_runtime'
  | 'game_assertion'
  | 'harness_error';

export type SideEffect =
  | { kind: 'acquire_lease_and_invoke'; taskId: string; agentId: string }
  | { kind: 'run_harness'; taskId: string; operationId: string; checkpointId: string }
  | { kind: 'handoff'; taskId: string; checkpointId: string; toAgentId: string }
  | { kind: 'release_project_lease'; operationId: string; reason: string }
  | { kind: 'update_agent_status'; agentId: string; status: AgentStatus; cooldownSeconds?: number }
  | { kind: 'wait_for_available_agent'; taskId: string }
  | { kind: 'capture_task_screenshot'; taskId: string; checkpointId: string }
  | { kind: 'dispatch_next_eligible_tasks'; completedTaskId: string }
  | { kind: 'retry_harness'; taskId: string; operationId: string; harnessFailureCount: number }
  | { kind: 'retry_task_with_veto'; taskId: string; toAgentId: string; enforceStrategyChange: boolean }
  | { kind: 'notify_user'; taskId: string; reason: string }
  | { kind: 'rollback_checkpoint'; targetCheckpointId: string };

export interface ActiveExecutionContext {
  agentId: string;
  operationId: string;
  leaseEpoch: number;
}

export type MachineEvent =
  | { type: 'DISPATCH_NEXT_TASK' }
  | { type: 'AGENT_STARTED'; agentId: string; operationId: string; leaseEpoch: number }
  | { type: 'AGENT_SUBMITTED_CODE'; agentId: string; operationId: string; leaseEpoch: number; checkpointId: string }
  | { type: 'AGENT_HIT_85_WARNING'; agentId: string; operationId: string; leaseEpoch: number; checkpointId: string }
  | { type: 'AGENT_HIT_429_OR_SIMULATED'; agentId: string; operationId: string; leaseEpoch: number; cooldownSeconds: number }
  | { type: 'AGENT_BUDGET_EXHAUSTED'; agentId: string; operationId: string; leaseEpoch: number }
  | {
      type: 'HARNESS_REPORTED';
      operationId: string;
      leaseEpoch: number;
      harnessRunId: string;
      snapshotMatches: boolean;
      passed: boolean;
      failureSource: FailureSource;
    }
  | { type: 'ROLLBACK_LAST_TURN'; targetCheckpointId: string }
  | { type: 'USER_UNBLOCKED_TASK' };

export interface TaskContext {
  id: string;
  status: TaskStatus;
  assignedAgentId: string | null;
  allDependenciesCompleted: boolean;
  requiredCapabilities: string[];
  attemptCount: number;
  maxAttempts: number;
  harnessFailureCount: number;
  maxHarnessFailures: number;
  lastCheckpointId: string | null;
  requireStrategyChange: boolean;
}

export interface AgentContext {
  id: string;
  isEnabled: boolean;
  capabilities: string[];
  status: AgentStatus;
  tokensUsed: number;
  reservedTokens: number;
  dailyLimit: number;
  cooldownUntil: Date | null;
  lastDispatchedAt: Date | null;
}

/**
 * Seleção justa: compatibilidade -> disponibilidade -> menor % de orçamento -> maior ociosidade.
 */
export function selectNextAvailableAgent(
  agents: AgentContext[],
  requiredCapabilities: string[],
  excludeAgentId?: string | null,
  now: Date = new Date()
): AgentContext | null {
  const eligible = agents
    .filter((a) => {
      if (!a.isEnabled) return false;
      if (a.id === excludeAgentId) return false;
      if (a.status === 'warning_85' || a.status === 'budget_exhausted') return false;
      if (a.status === 'rate_limited_429' && a.cooldownUntil && a.cooldownUntil > now) {
        return false;
      }
      if (a.tokensUsed + a.reservedTokens >= a.dailyLimit) return false;
      const hasCaps = requiredCapabilities.every((cap) => a.capabilities.includes(cap));
      return hasCaps;
    })
    .sort((a, b) => {
      const ratioA = (a.tokensUsed + a.reservedTokens) / Math.max(1, a.dailyLimit);
      const ratioB = (b.tokensUsed + b.reservedTokens) / Math.max(1, b.dailyLimit);
      if (Math.abs(ratioA - ratioB) > 0.0001) {
        return ratioA - ratioB;
      }
      const timeA = a.lastDispatchedAt ? a.lastDispatchedAt.getTime() : 0;
      const timeB = b.lastDispatchedAt ? b.lastDispatchedAt.getTime() : 0;
      return timeA - timeB;
    });

  return eligible[0] ?? null;
}

function matchesActiveExecution(
  active: ActiveExecutionContext | null,
  agentId: string,
  operationId: string,
  leaseEpoch: number
): boolean {
  if (!active) return false;
  return (
    active.agentId === agentId &&
    active.operationId === operationId &&
    active.leaseEpoch === leaseEpoch
  );
}

/**
 * Transição pura com validação de fencing token (leaseEpoch), operação ativa e dependências do DAG.
 */
export function transitionTask(
  task: TaskContext,
  event: MachineEvent,
  agents: AgentContext[],
  activeExecution: ActiveExecutionContext | null,
  now: Date = new Date()
): {
  nextTask: TaskContext;
  sideEffects: SideEffect[];
  rejectedReason?: string;
} {
  const next: TaskContext = { ...task };
  const sideEffects: SideEffect[] = [];

  switch (event.type) {
    case 'DISPATCH_NEXT_TASK': {
      if (task.status !== 'pending') {
        return { nextTask: next, sideEffects, rejectedReason: 'task_not_pending' };
      }
      if (!task.allDependenciesCompleted) {
        return { nextTask: next, sideEffects, rejectedReason: 'unmet_dependencies' };
      }
      const chosen = selectNextAvailableAgent(agents, task.requiredCapabilities, null, now);
      if (!chosen) {
        next.assignedAgentId = null;
        sideEffects.push({ kind: 'wait_for_available_agent', taskId: task.id });
        return { nextTask: next, sideEffects };
      }
      next.status = 'assigned';
      next.assignedAgentId = chosen.id;
      sideEffects.push({ kind: 'acquire_lease_and_invoke', taskId: task.id, agentId: chosen.id });
      return { nextTask: next, sideEffects };
    }

    case 'AGENT_STARTED': {
      if (!matchesActiveExecution(activeExecution, event.agentId, event.operationId, event.leaseEpoch)) {
        return { nextTask: next, sideEffects, rejectedReason: 'stale_or_invalid_execution' };
      }
      if (task.status !== 'assigned') {
        return { nextTask: next, sideEffects, rejectedReason: 'invalid_state_for_start' };
      }
      next.status = 'in_progress';
      return { nextTask: next, sideEffects };
    }

    case 'AGENT_SUBMITTED_CODE': {
      if (!matchesActiveExecution(activeExecution, event.agentId, event.operationId, event.leaseEpoch)) {
        return { nextTask: next, sideEffects, rejectedReason: 'stale_or_invalid_execution' };
      }
      if (task.status !== 'in_progress') {
        return { nextTask: next, sideEffects, rejectedReason: 'invalid_state_for_submit' };
      }
      // Lease NÃO é liberado aqui: permanece retido até validação e commit!
      next.status = 'validating';
      next.lastCheckpointId = event.checkpointId;
      sideEffects.push({
        kind: 'run_harness',
        taskId: task.id,
        operationId: event.operationId,
        checkpointId: event.checkpointId,
      });
      return { nextTask: next, sideEffects };
    }

    case 'AGENT_HIT_85_WARNING': {
      if (!matchesActiveExecution(activeExecution, event.agentId, event.operationId, event.leaseEpoch)) {
        return { nextTask: next, sideEffects, rejectedReason: 'stale_or_invalid_execution' };
      }
      next.lastCheckpointId = event.checkpointId;
      sideEffects.push(
        { kind: 'release_project_lease', operationId: event.operationId, reason: 'warning_85_handoff' },
        { kind: 'update_agent_status', agentId: event.agentId, status: 'warning_85' }
      );

      const successor = selectNextAvailableAgent(agents, task.requiredCapabilities, event.agentId, now);
      if (successor) {
        next.status = 'assigned';
        next.assignedAgentId = successor.id;
        sideEffects.push({
          kind: 'handoff',
          taskId: task.id,
          checkpointId: event.checkpointId,
          toAgentId: successor.id,
        });
      } else {
        next.status = 'pending';
        next.assignedAgentId = null;
        sideEffects.push({ kind: 'wait_for_available_agent', taskId: task.id });
      }
      return { nextTask: next, sideEffects };
    }

    case 'AGENT_HIT_429_OR_SIMULATED':
    case 'AGENT_BUDGET_EXHAUSTED': {
      if (!matchesActiveExecution(activeExecution, event.agentId, event.operationId, event.leaseEpoch)) {
        return { nextTask: next, sideEffects, rejectedReason: 'stale_or_invalid_execution' };
      }
      const nextAgentStatus: AgentStatus =
        event.type === 'AGENT_HIT_429_OR_SIMULATED' ? 'rate_limited_429' : 'budget_exhausted';

      sideEffects.push(
        { kind: 'release_project_lease', operationId: event.operationId, reason: nextAgentStatus },
        {
          kind: 'update_agent_status',
          agentId: event.agentId,
          status: nextAgentStatus,
          cooldownSeconds: event.type === 'AGENT_HIT_429_OR_SIMULATED' ? event.cooldownSeconds : undefined,
        }
      );

      const successor = selectNextAvailableAgent(agents, task.requiredCapabilities, event.agentId, now);
      if (successor) {
        next.status = 'assigned';
        next.assignedAgentId = successor.id;
        sideEffects.push({
          kind: 'handoff',
          taskId: task.id,
          checkpointId: task.lastCheckpointId ?? 'INITIAL',
          toAgentId: successor.id,
        });
      } else {
        next.status = 'pending';
        next.assignedAgentId = null;
        sideEffects.push({ kind: 'wait_for_available_agent', taskId: task.id });
      }
      return { nextTask: next, sideEffects };
    }

    case 'HARNESS_REPORTED': {
      if (!activeExecution || activeExecution.operationId !== event.operationId || activeExecution.leaseEpoch !== event.leaseEpoch) {
        return { nextTask: next, sideEffects, rejectedReason: 'stale_harness_report' };
      }
      if (task.status !== 'validating') {
        return { nextTask: next, sideEffects, rejectedReason: 'task_not_validating' };
      }
      if (!event.snapshotMatches) {
        return { nextTask: next, sideEffects, rejectedReason: 'snapshot_hash_mismatch' };
      }

      if (event.passed) {
        next.status = 'completed';
        next.requireStrategyChange = false;
        next.harnessFailureCount = 0;
        sideEffects.push(
          { kind: 'release_project_lease', operationId: event.operationId, reason: 'task_completed' },
          { kind: 'capture_task_screenshot', taskId: task.id, checkpointId: task.lastCheckpointId ?? '' },
          { kind: 'dispatch_next_eligible_tasks', completedTaskId: task.id }
        );
        return { nextTask: next, sideEffects };
      }

      // Falha de infraestrutura do harness com limite controlado
      if (event.failureSource === 'harness_error') {
        next.harnessFailureCount += 1;
        if (next.harnessFailureCount >= task.maxHarnessFailures) {
          next.status = 'blocked_user';
          sideEffects.push(
            { kind: 'release_project_lease', operationId: event.operationId, reason: 'harness_repeated_failure' },
            { kind: 'notify_user', taskId: task.id, reason: 'harness_infrastructure_failure_limit' }
          );
          return { nextTask: next, sideEffects };
        }
        sideEffects.push({
          kind: 'retry_harness',
          taskId: task.id,
          operationId: event.operationId,
          harnessFailureCount: next.harnessFailureCount,
        });
        return { nextTask: next, sideEffects };
      }

      // Falha real do código do jogo
      next.attemptCount += 1;
      sideEffects.push({
        kind: 'release_project_lease',
        operationId: event.operationId,
        reason: 'validation_veto',
      });

      if (next.attemptCount >= task.maxAttempts) {
        next.status = 'blocked_user';
        sideEffects.push({ kind: 'notify_user', taskId: task.id, reason: 'max_code_attempts_reached' });
        return { nextTask: next, sideEffects };
      }

      if (next.attemptCount === 2) {
        next.requireStrategyChange = true;
      }

      const successor =
        selectNextAvailableAgent(agents, task.requiredCapabilities, task.assignedAgentId, now) ??
        selectNextAvailableAgent(agents, task.requiredCapabilities, null, now);

      if (!successor) {
        next.status = 'pending';
        next.assignedAgentId = null;
        sideEffects.push({ kind: 'wait_for_available_agent', taskId: task.id });
        return { nextTask: next, sideEffects };
      }

      next.status = 'assigned';
      next.assignedAgentId = successor.id;
      sideEffects.push({
        kind: 'retry_task_with_veto',
        taskId: task.id,
        toAgentId: successor.id,
        enforceStrategyChange: next.requireStrategyChange,
      });
      return { nextTask: next, sideEffects };
    }

    case 'ROLLBACK_LAST_TURN': {
      next.status = 'pending';
      next.assignedAgentId = null;
      next.lastCheckpointId = event.targetCheckpointId;
      sideEffects.push({ kind: 'rollback_checkpoint', targetCheckpointId: event.targetCheckpointId });
      return { nextTask: next, sideEffects };
    }

    case 'USER_UNBLOCKED_TASK': {
      if (task.status !== 'blocked_user') {
        return { nextTask: next, sideEffects, rejectedReason: 'task_not_blocked' };
      }
      next.status = 'pending';
      next.assignedAgentId = null;
      next.attemptCount = 0;
      next.harnessFailureCount = 0;
      next.requireStrategyChange = false;
      return { nextTask: next, sideEffects };
    }
  }
}
