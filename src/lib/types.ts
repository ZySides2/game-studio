export interface ProjectFile {
  id: string;
  path: string;
  currentVersion: number;
  content: string;
  isDeleted: boolean;
  updatedByAgent: string | null;
  updatedAt: string;
}

export interface FileVersionRecord {
  id: string;
  fileId: string;
  path: string;
  version: number;
  content: string;
  isDeleted: boolean;
  checkpointId: string | null;
  createdByAgent: string;
  createdAt: string;
}

export interface ProjectTask {
  id: string;
  sequenceOrder: number;
  title: string;
  description: string;
  dependsOn: string[];
  requiredCapabilities: string[];
  interfaceContract: Record<string, string>;
  acceptanceCriteria: string[];
  status: 'pending' | 'assigned' | 'in_progress' | 'validating' | 'completed' | 'blocked_user' | 'failed';
  assignedAgentId: string | null;
  attemptCount: number;
  maxAttempts: number;
  harnessFailureCount: number;
  maxHarnessFailures: number;
  lastFailureSource: 'none' | 'game_runtime' | 'game_assertion' | 'harness_error';
  requireStrategyChange: boolean;
}

export interface AgentInfo {
  id: string;
  displayName: string;
  provider: string;
  modelName: string;
  capabilities: string[];
  isEnabled: boolean;
  status: 'available' | 'warning_85' | 'rate_limited_429' | 'budget_exhausted';
  dailyLimit: number;
  tokensUsed: number;
  reservedTokens: number;
  costUsedUsd: number;
  cooldownUntil: string | null;
  lastDispatchedAt: string | null;
}

export interface CheckpointRecord {
  id: string;
  operationId: string;
  taskId: string;
  agentId: string;
  turnNumber: number;
  leaseEpoch: number;
  status: 'in_progress' | 'ready_for_validation' | 'handoff_limit' | 'handoff_429' | 'completed' | 'failed';
  payload: {
    operation_id: string;
    task_id: string;
    agent_id: string;
    lease_epoch: number;
    status: string;
    approach_strategy: string;
    completed: string[];
    remaining: string[];
    modified_files: Array<{
      path: string;
      action: 'create' | 'update' | 'delete';
      from_version: number;
      to_version: number;
      summary: string;
    }>;
    current_state: {
      is_runnable: boolean;
      exposed_debug_globals: string[];
      active_contracts: Record<string, string>;
    };
    test_result: {
      executed: boolean;
      passed: boolean;
      failure_source: 'none' | 'game_runtime' | 'game_assertion' | 'harness_error';
      harness_run_id: string | null;
      nonce: string | null;
      project_snapshot_hash: string | null;
      tested_files: Array<{ path: string; version: number }>;
      fps_measured: number | null;
      logs: string[];
    };
    risks: string[];
    instructions_for_successor: string;
  };
  tokensSpent: number;
  costUsd: number;
  createdAt: string;
}

export interface StudioEvent {
  id: string;
  taskId: string | null;
  agentId: string | null;
  actorType: 'agent' | 'system' | 'user' | 'harness';
  layer: 'raw' | 'summary' | 'archive';
  eventType: string;
  summary: string;
  createdAt: string;
}

export interface StudioProjectState {
  id: string;
  name: string;
  promptOriginal: string;
  status: 'active' | 'paused' | 'completed';
  activeAgentId: string | null;
  activeTaskId: string | null;
  activeOperationId: string | null;
  leaseExpiresAt: string | null;
  leaseEpoch: number;
  totalCostUsd: number;
  invariants: string[];
  agents: AgentInfo[];
  tasks: ProjectTask[];
  files: ProjectFile[];
  fileVersions: FileVersionRecord[];
  checkpoints: CheckpointRecord[];
  events: StudioEvent[];
}
