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
  /** Retry de qualidade já usado neste episódio de falha (Fase 1, item 1): o mesmo agente já tentou de novo uma vez com o erro exato. Ausente = false (tarefas antigas). */
  qualityRetryUsed?: boolean;
  /** Erro exato da última falha de qualidade, para o prompt do retry (máx. ~600 caracteres). Ausente = null. */
  lastQualityError?: string | null;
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

/** Limite conhecido de um provedor/modelo (tabela provider_limits): a verdade
 * sobre o muro, não um número digitado. NULL = desconhecido (nunca inventado).
 * source 'documented' = verificado em doc oficial; 'learned' = aprendido de
 * um erro 413/429 real do provedor. */
export interface ProviderLimit {
  providerKind: string;
  modelName: string;
  baseUrl: string;
  contextWindowTokens: number | null;
  maxOutputTokens: number | null;
  tpmLimit: number | null;
  rpmLimit: number | null;
  rpdLimit: number | null;
  tpdLimit: number | null;
  source: 'documented' | 'learned';
  sourceDetail: string | null;
  learnedAt: string | null;
}

/** Entrada do índice de arquivos do jogo (tabela project_file_index): o mapa compartilhado entre as IAs, a ZySide e o Aiden. */
export interface FileIndexEntry {
  /** Caminho no projeto, ex.: src/main.js. */
  path: string;
  /** 1 frase: o que o arquivo faz. */
  summary: string;
  /** Exports/funções principais. */
  symbols: string[];
  /** Arquivos que ele importa/usa (caminhos relativos ao projeto). */
  dependencies: string[];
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
    /** Evidência por critério (só em turnos "sem mudança" — formato v3, 11/12/2026). */
    no_change_evidence?: Array<{ criterion: string; file: string; evidence: string }>;
    /** Entradas do índice de arquivos dos arquivos mudados neste turno (formato v3, 11/12/2026). */
    file_index?: FileIndexEntry[];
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
