-- ============================================================================
-- MULTI-IA HTML GAME STUDIO — SCHEMA V2 (MARCO 1 CONSOLIDADO)
-- ============================================================================
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Função auxiliar para atualizar updated_at
CREATE OR REPLACE FUNCTION public.tg_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 1. AGENTES (CONFIGURÁVEIS, SEM PAPÉIS FIXOS NO SCHEMA)
-- ============================================================================
CREATE TABLE public.agents (
  id TEXT PRIMARY KEY, -- Ex: 'claude-sonnet', 'gpt-4o', 'gemini-pro'
  display_name TEXT NOT NULL,
  provider TEXT NOT NULL,
  model_name TEXT NOT NULL,
  capabilities TEXT[] NOT NULL DEFAULT ARRAY['code', 'planning'],
  is_enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.agents (id, display_name, provider, model_name, capabilities) VALUES
  ('gemini-default', 'Gemini', 'google', 'gemini-2.5-pro', ARRAY['planning', 'code', 'review']),
  ('claude-default', 'Claude', 'anthropic', 'claude-sonnet-4', ARRAY['code', 'architecture', 'review']),
  ('gpt-default', 'GPT', 'openai', 'gpt-4.1', ARRAY['code', 'review', 'assets'])
ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 2. PROJETOS (COM LEASE PERSISTENTE E FENCING TOKEN) E INVARIANTES
-- ============================================================================
CREATE TABLE public.projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prompt_original TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed')),

  -- Lease persistente (substitui file_locks no Marco 1)
  active_agent_id TEXT NULL REFERENCES public.agents(id),
  active_task_id UUID NULL,
  active_operation_id UUID NULL,
  lease_expires_at TIMESTAMPTZ NULL,
  lease_epoch BIGINT NOT NULL DEFAULT 0 CHECK (lease_epoch >= 0),

  total_cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0 CHECK (total_cost_usd >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_projects_updated_at
  BEFORE UPDATE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TABLE public.project_invariants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  rule_text TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, project_id)
);

-- ============================================================================
-- 3. ARQUIVOS E VERSIONAMENTO IMUTÁVEL (COM TOMBSTONES PARA EXCLUSÃO)
-- ============================================================================
CREATE TABLE public.project_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  current_version INT NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  content TEXT NOT NULL,
  is_deleted BOOLEAN NOT NULL DEFAULT false,
  deleted_at TIMESTAMPTZ NULL,
  updated_by_agent TEXT NULL REFERENCES public.agents(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, path),
  UNIQUE (id, project_id)
);

CREATE TRIGGER trg_project_files_updated_at
  BEFORE UPDATE ON public.project_files
  FOR EACH ROW EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TABLE public.file_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id UUID NOT NULL,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  version INT NOT NULL CHECK (version >= 1),
  content TEXT NOT NULL,
  is_deleted BOOLEAN NOT NULL DEFAULT false,
  checkpoint_id UUID NULL,
  created_by_agent TEXT NOT NULL REFERENCES public.agents(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (file_id, version),
  UNIQUE (id, project_id),
  FOREIGN KEY (file_id, project_id) REFERENCES public.project_files(id, project_id) ON DELETE CASCADE
);

-- ============================================================================
-- 4. ORÇAMENTO (CONFIGURAÇÃO DO USUÁRIO VS. CONTADORES OPERACIONAIS) E LEDGER
-- ============================================================================
-- Tabela editável pelo usuário (preferências de limite diário)
CREATE TABLE public.agent_budget_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  daily_token_limit BIGINT NOT NULL DEFAULT 200000 CHECK (daily_token_limit > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, agent_id)
);

-- Tabela operacional (escrita bloqueada para o cliente)
CREATE TABLE public.agent_budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  budget_date DATE NOT NULL DEFAULT CURRENT_DATE,
  daily_token_limit BIGINT NOT NULL DEFAULT 200000 CHECK (daily_token_limit > 0),
  reserved_tokens BIGINT NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  tokens_used BIGINT NOT NULL DEFAULT 0 CHECK (tokens_used >= 0),
  cost_used_usd NUMERIC(12, 6) NOT NULL DEFAULT 0 CHECK (cost_used_usd >= 0),
  status TEXT NOT NULL DEFAULT 'available' CHECK (
    status IN ('available', 'warning_85', 'rate_limited_429', 'budget_exhausted')
  ),
  cooldown_until TIMESTAMPTZ NULL,
  last_dispatched_at TIMESTAMPTZ NULL,
  UNIQUE (user_id, agent_id, budget_date)
);

-- Ledger idempotente de chamadas aos provedores
CREATE TABLE public.usage_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_call_id TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  operation_id UUID NOT NULL,
  agent_id TEXT NOT NULL REFERENCES public.agents(id),
  provider TEXT NOT NULL,
  model_name TEXT NOT NULL,
  input_tokens BIGINT NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens BIGINT NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  cached_tokens BIGINT NOT NULL DEFAULT 0 CHECK (cached_tokens >= 0),
  reserved_tokens BIGINT NOT NULL DEFAULT 0 CHECK (reserved_tokens >= 0),
  cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  reconciliation_status TEXT NOT NULL DEFAULT 'settled' CHECK (
    reconciliation_status IN ('reserved', 'settled', 'rate_limited_no_usage', 'usage_unknown', 'cancelled')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 5. GRAFO DE TAREFAS (DAG NORMALIZADO E SEM CICLOS)
-- ============================================================================
CREATE TABLE public.tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  sequence_order INT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  required_capabilities TEXT[] NOT NULL DEFAULT ARRAY['code'],
  interface_contract JSONB NOT NULL DEFAULT '{}'::jsonb,
  acceptance_criteria JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'assigned', 'in_progress', 'validating', 'completed', 'blocked_user', 'failed')
  ),
  assigned_agent_id TEXT NULL REFERENCES public.agents(id),
  attempt_count INT NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempts INT NOT NULL DEFAULT 3 CHECK (max_attempts >= 1),
  harness_failure_count INT NOT NULL DEFAULT 0 CHECK (harness_failure_count >= 0),
  max_harness_failures INT NOT NULL DEFAULT 2 CHECK (max_harness_failures >= 1),
  last_failure_source TEXT NOT NULL DEFAULT 'none' CHECK (
    last_failure_source IN ('none', 'game_runtime', 'game_assertion', 'harness_error')
  ),
  require_strategy_change BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, project_id)
);

CREATE TRIGGER trg_tasks_updated_at
  BEFORE UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.tg_set_updated_at();

CREATE TABLE public.task_dependencies (
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  task_id UUID NOT NULL,
  depends_on_task_id UUID NOT NULL,
  PRIMARY KEY (task_id, depends_on_task_id),
  CHECK (task_id <> depends_on_task_id),
  FOREIGN KEY (task_id, project_id) REFERENCES public.tasks(id, project_id) ON DELETE CASCADE,
  FOREIGN KEY (depends_on_task_id, project_id) REFERENCES public.tasks(id, project_id) ON DELETE CASCADE
);

-- Trigger para impedir ciclos no DAG
CREATE OR REPLACE FUNCTION public.tg_prevent_task_cycle()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  has_cycle BOOLEAN;
BEGIN
  WITH RECURSIVE ancestors(node_id) AS (
    SELECT NEW.depends_on_task_id
    UNION
    SELECT td.depends_on_task_id
    FROM public.task_dependencies td
    JOIN ancestors a ON td.task_id = a.node_id
    WHERE td.project_id = NEW.project_id
  )
  SELECT EXISTS (SELECT 1 FROM ancestors WHERE node_id = NEW.task_id) INTO has_cycle;

  IF has_cycle THEN
    RAISE EXCEPTION 'Ciclo detectado em task_dependencies para task_id=%', NEW.task_id;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_prevent_task_cycle
  BEFORE INSERT OR UPDATE ON public.task_dependencies
  FOR EACH ROW EXECUTE FUNCTION public.tg_prevent_task_cycle();

-- ============================================================================
-- 6. OPERAÇÕES IDEMPOTENTES, CHECKPOINTS, HARNESS RUNS E OUTBOX
-- ============================================================================
CREATE TABLE public.operations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id UUID NOT NULL UNIQUE,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  task_id UUID NOT NULL,
  agent_id TEXT NOT NULL REFERENCES public.agents(id),
  request_hash TEXT NOT NULL,
  lease_epoch BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'running', 'committing', 'committed', 'failed', 'interrupted')
  ),
  result JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ NULL,
  UNIQUE (id, project_id),
  FOREIGN KEY (task_id, project_id) REFERENCES public.tasks(id, project_id) ON DELETE CASCADE
);

CREATE TABLE public.checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  operation_id UUID NOT NULL UNIQUE REFERENCES public.operations(operation_id) ON DELETE RESTRICT,
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  task_id UUID NOT NULL,
  agent_id TEXT NOT NULL REFERENCES public.agents(id),
  turn_number INT NOT NULL CHECK (turn_number >= 1),
  lease_epoch BIGINT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('in_progress', 'ready_for_validation', 'handoff_limit', 'handoff_429', 'completed', 'failed')
  ),
  payload JSONB NOT NULL,
  tokens_spent BIGINT NOT NULL DEFAULT 0 CHECK (tokens_spent >= 0),
  cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  screenshot_url TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (task_id, turn_number),
  UNIQUE (id, project_id),
  FOREIGN KEY (task_id, project_id) REFERENCES public.tasks(id, project_id) ON DELETE CASCADE
);

ALTER TABLE public.file_versions
  ADD CONSTRAINT fk_file_versions_checkpoint
  FOREIGN KEY (checkpoint_id, project_id) REFERENCES public.checkpoints(id, project_id) ON DELETE SET NULL;

-- Execuções registradas do test-harness (vincula nonce ao snapshot exato)
CREATE TABLE public.harness_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  task_id UUID NOT NULL,
  operation_id UUID NOT NULL REFERENCES public.operations(operation_id) ON DELETE CASCADE,
  nonce TEXT NOT NULL UNIQUE,
  project_snapshot_hash TEXT NOT NULL,
  tested_files JSONB NOT NULL, -- [{"path": "src/main.js", "version": 3}]
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'passed', 'failed', 'expired')),
  failure_source TEXT NOT NULL DEFAULT 'none' CHECK (
    failure_source IN ('none', 'game_runtime', 'game_assertion', 'harness_error')
  ),
  report_payload JSONB NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ NULL,
  FOREIGN KEY (task_id, project_id) REFERENCES public.tasks(id, project_id) ON DELETE CASCADE
);

-- Transactional Outbox para efeitos colaterais
CREATE TABLE public.outbox_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  operation_id UUID NULL,
  effect_kind TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'processed', 'dead_letter')),
  retry_count INT NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 7. DIÁRIO DE EVENTOS EM 3 CAMADAS
-- ============================================================================
CREATE TABLE public.events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  task_id UUID NULL,
  agent_id TEXT NULL REFERENCES public.agents(id),
  actor_type TEXT NOT NULL DEFAULT 'agent' CHECK (actor_type IN ('agent', 'system', 'user', 'harness')),
  layer TEXT NOT NULL DEFAULT 'raw' CHECK (layer IN ('raw', 'summary', 'archive')),
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (task_id, project_id) REFERENCES public.tasks(id, project_id) ON DELETE SET NULL
);

-- ============================================================================
-- ÍNDICES ESSENCIAIS
-- ============================================================================
CREATE INDEX idx_projects_user ON public.projects(user_id);
CREATE INDEX idx_projects_lease ON public.projects(lease_expires_at) WHERE active_operation_id IS NOT NULL;
CREATE INDEX idx_files_project ON public.project_files(project_id) WHERE is_deleted = false;
CREATE INDEX idx_versions_file ON public.file_versions(file_id, version DESC);
CREATE INDEX idx_tasks_project_status ON public.tasks(project_id, status, sequence_order);
CREATE INDEX idx_task_deps_depends_on ON public.task_dependencies(depends_on_task_id);
CREATE INDEX idx_checkpoints_project_task ON public.checkpoints(project_id, task_id, created_at DESC);
CREATE INDEX idx_harness_runs_nonce ON public.harness_runs(nonce);
CREATE INDEX idx_outbox_pending ON public.outbox_events(status, available_at) WHERE status = 'pending';
CREATE INDEX idx_events_project_layer ON public.events(project_id, layer, created_at DESC);
CREATE INDEX idx_budgets_user_date ON public.agent_budgets(user_id, budget_date);

-- ============================================================================
-- ROW LEVEL SECURITY (RLS) E PRIVILÉGIOS RESTRITIVOS
-- ============================================================================
ALTER TABLE public.agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_invariants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.file_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_budget_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usage_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.task_dependencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.harness_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;

-- 1. Agentes: apenas leitura para autenticados
CREATE POLICY "Authenticated read agents" ON public.agents
  FOR SELECT TO authenticated USING (true);
REVOKE INSERT, UPDATE, DELETE ON public.agents FROM authenticated;

-- 2. Projetos e Invariantes: leitura do dono (mutações operacionais via backend/RPC)
CREATE POLICY "Users read own projects" ON public.projects
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
CREATE POLICY "Users create own projects" ON public.projects
  FOR INSERT TO authenticated WITH CHECK (user_id = (SELECT auth.uid()));
REVOKE UPDATE, DELETE ON public.projects FROM authenticated;

CREATE POLICY "Users manage own invariants" ON public.project_invariants
  FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())));

-- 3. Configurações de orçamento: usuário pode gerenciar suas próprias metas
CREATE POLICY "Users manage own budget configs" ON public.agent_budget_configs
  FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- 4. Tabelas operacionais/financeiras: SOMENTE LEITURA pelo proprietário
CREATE POLICY "Users read own budgets" ON public.agent_budgets
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
REVOKE INSERT, UPDATE, DELETE ON public.agent_budgets FROM authenticated;

CREATE POLICY "Users read own usage ledger" ON public.usage_ledger
  FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
REVOKE INSERT, UPDATE, DELETE ON public.usage_ledger FROM authenticated;

CREATE POLICY "Users read own files" ON public.project_files
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())));
REVOKE INSERT, UPDATE, DELETE ON public.project_files FROM authenticated;

CREATE POLICY "Users read own file versions" ON public.file_versions
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())));
REVOKE INSERT, UPDATE, DELETE ON public.file_versions FROM authenticated;

CREATE POLICY "Users read own tasks" ON public.tasks
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())));
REVOKE INSERT, UPDATE, DELETE ON public.tasks FROM authenticated;

CREATE POLICY "Users read own task dependencies" ON public.task_dependencies
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())));
REVOKE INSERT, UPDATE, DELETE ON public.task_dependencies FROM authenticated;

CREATE POLICY "Users read own operations" ON public.operations
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())));
REVOKE INSERT, UPDATE, DELETE ON public.operations FROM authenticated;

CREATE POLICY "Users read own checkpoints" ON public.checkpoints
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())));
REVOKE INSERT, UPDATE, DELETE ON public.checkpoints FROM authenticated;

CREATE POLICY "Users read own harness runs" ON public.harness_runs
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())));
REVOKE INSERT, UPDATE, DELETE ON public.harness_runs FROM authenticated;

CREATE POLICY "Users read own outbox" ON public.outbox_events
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())));
REVOKE INSERT, UPDATE, DELETE ON public.outbox_events FROM authenticated;

CREATE POLICY "Users read own events" ON public.events
  FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_id AND p.user_id = (SELECT auth.uid())));
REVOKE INSERT, UPDATE, DELETE ON public.events FROM authenticated;
