-- ============================================================================
-- RPCs TRANSACIONAIS V2 — LEASE, FENCING TOKEN, ORÇAMENTO E ROLLBACK ATÔMICO
-- ============================================================================

-- 1. Aquisição atômica de lease com incremento de lease_epoch (fencing token)
CREATE OR REPLACE FUNCTION public.rpc_acquire_project_lease(
  p_project_id UUID,
  p_task_id UUID,
  p_agent_id TEXT,
  p_operation_id UUID,
  p_lease_seconds INT DEFAULT 90
)
RETURNS TABLE (
  acquired BOOLEAN,
  lease_epoch BIGINT,
  reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_proj public.projects%ROWTYPE;
  v_unmet_deps INT;
BEGIN
  SELECT * INTO v_proj
  FROM public.projects
  WHERE id = p_project_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 0::BIGINT, 'project_not_found';
    RETURN;
  END IF;

  -- Verifica se já existe lease ativo e não expirado
  IF v_proj.active_operation_id IS NOT NULL
     AND v_proj.lease_expires_at IS NOT NULL
     AND v_proj.lease_expires_at > now() THEN
    RETURN QUERY SELECT false, v_proj.lease_epoch, 'lease_currently_held';
    RETURN;
  END IF;

  -- Verifica se todas as dependências da tarefa estão concluídas
  SELECT COUNT(*) INTO v_unmet_deps
  FROM public.task_dependencies td
  JOIN public.tasks dep ON dep.id = td.depends_on_task_id AND dep.project_id = td.project_id
  WHERE td.project_id = p_project_id
    AND td.task_id = p_task_id
    AND dep.status <> 'completed';

  IF v_unmet_deps > 0 THEN
    RETURN QUERY SELECT false, v_proj.lease_epoch, 'unmet_task_dependencies';
    RETURN;
  END IF;

  UPDATE public.projects
  SET
    active_agent_id = p_agent_id,
    active_task_id = p_task_id,
    active_operation_id = p_operation_id,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    lease_epoch = v_proj.lease_epoch + 1
  WHERE id = p_project_id
  RETURNING projects.lease_epoch INTO lease_epoch;

  RETURN QUERY SELECT true, lease_epoch, 'acquired';
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_acquire_project_lease(UUID, UUID, TEXT, UUID, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_acquire_project_lease(UUID, UUID, TEXT, UUID, INT) TO service_role;

-- 2. Heartbeat do servidor para renovar lease ativo sem alterar epoch
CREATE OR REPLACE FUNCTION public.rpc_heartbeat_project_lease(
  p_project_id UUID,
  p_operation_id UUID,
  p_lease_epoch BIGINT,
  p_lease_seconds INT DEFAULT 90
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_updated INT;
BEGIN
  UPDATE public.projects
  SET lease_expires_at = now() + make_interval(secs => p_lease_seconds)
  WHERE id = p_project_id
    AND active_operation_id = p_operation_id
    AND lease_epoch = p_lease_epoch
    AND lease_expires_at > now();

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_heartbeat_project_lease(UUID, UUID, BIGINT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_heartbeat_project_lease(UUID, UUID, BIGINT, INT) TO service_role;

-- 3. Reserva atômica de tokens antes de chamar o provedor
CREATE OR REPLACE FUNCTION public.rpc_reserve_agent_budget(
  p_user_id UUID,
  p_agent_id TEXT,
  p_tokens_to_reserve BIGINT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_budget public.agent_budgets%ROWTYPE;
  v_cfg_limit BIGINT;
BEGIN
  SELECT daily_token_limit INTO v_cfg_limit
  FROM public.agent_budget_configs
  WHERE user_id = p_user_id AND agent_id = p_agent_id;

  INSERT INTO public.agent_budgets (user_id, agent_id, budget_date, daily_token_limit)
  VALUES (p_user_id, p_agent_id, CURRENT_DATE, COALESCE(v_cfg_limit, 200000))
  ON CONFLICT (user_id, agent_id, budget_date) DO NOTHING;

  SELECT * INTO v_budget
  FROM public.agent_budgets
  WHERE user_id = p_user_id
    AND agent_id = p_agent_id
    AND budget_date = CURRENT_DATE
  FOR UPDATE;

  IF v_budget.status IN ('warning_85', 'budget_exhausted') THEN
    RETURN false;
  END IF;

  IF v_budget.status = 'rate_limited_429'
     AND v_budget.cooldown_until IS NOT NULL
     AND v_budget.cooldown_until > now() THEN
    RETURN false;
  END IF;

  IF (v_budget.tokens_used + v_budget.reserved_tokens + p_tokens_to_reserve) > v_budget.daily_token_limit THEN
    RETURN false;
  END IF;

  UPDATE public.agent_budgets
  SET
    reserved_tokens = reserved_tokens + p_tokens_to_reserve,
    status = 'available',
    last_dispatched_at = now()
  WHERE id = v_budget.id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_reserve_agent_budget(UUID, TEXT, BIGINT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_reserve_agent_budget(UUID, TEXT, BIGINT) TO service_role;

-- 4. Rollback transacional com versões compensatórias e tombstones
CREATE OR REPLACE FUNCTION public.rpc_rollback_checkpoint(
  p_project_id UUID,
  p_target_checkpoint_id UUID,
  p_actor_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_proj public.projects%ROWTYPE;
  v_cp public.checkpoints%ROWTYPE;
  v_item JSONB;
  v_path TEXT;
  v_from_ver INT;
  v_to_ver INT;
  v_file public.project_files%ROWTYPE;
  v_prev_ver public.file_versions%ROWTYPE;
BEGIN
  -- 1. Bloqueia o projeto
  SELECT * INTO v_proj
  FROM public.projects
  WHERE id = p_project_id
  FOR UPDATE;

  IF NOT FOUND OR v_proj.user_id <> p_actor_user_id THEN
    RAISE EXCEPTION 'Projeto não encontrado ou acesso negado';
  END IF;

  -- 2. Valida checkpoint pertencente ao projeto
  SELECT * INTO v_cp
  FROM public.checkpoints
  WHERE id = p_target_checkpoint_id
    AND project_id = p_project_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Checkpoint não pertence ao projeto';
  END IF;

  -- 3. Verifica conflito posterior e aplica versões compensatórias
  FOR v_item IN SELECT * FROM jsonb_array_elements(v_cp.payload->'modified_files')
  LOOP
    v_path := v_item->>'path';
    v_from_ver := (v_item->>'from_version')::INT;
    v_to_ver := (v_item->>'to_version')::INT;

    SELECT * INTO v_file
    FROM public.project_files
    WHERE project_id = p_project_id AND path = v_path
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Arquivo % não encontrado para rollback', v_path;
    END IF;

    -- Recusa sobrescrever alterações posteriores ao checkpoint alvo
    IF v_file.current_version <> v_to_ver THEN
      RAISE EXCEPTION 'Conflito de rollback em %: versão atual (%) difere da versão do checkpoint (%)',
        v_path, v_file.current_version, v_to_ver;
    END IF;

    IF v_from_ver = 0 THEN
      -- Arquivo foi criado nesse turno -> tombstone em nova versão compensatória
      INSERT INTO public.file_versions (
        file_id, project_id, version, content, is_deleted, checkpoint_id, created_by_agent
      ) VALUES (
        v_file.id, p_project_id, v_file.current_version + 1, '', true, p_target_checkpoint_id, v_cp.agent_id
      );

      UPDATE public.project_files
      SET
        current_version = v_file.current_version + 1,
        content = '',
        is_deleted = true,
        deleted_at = now()
      WHERE id = v_file.id;
    ELSE
      -- Restaura conteúdo da versão anterior em uma nova versão compensatória
      SELECT * INTO v_prev_ver
      FROM public.file_versions
      WHERE file_id = v_file.id AND version = v_from_ver;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Versão anterior % de % não encontrada', v_from_ver, v_path;
      END IF;

      INSERT INTO public.file_versions (
        file_id, project_id, version, content, is_deleted, checkpoint_id, created_by_agent
      ) VALUES (
        v_file.id, p_project_id, v_file.current_version + 1, v_prev_ver.content,
        v_prev_ver.is_deleted, p_target_checkpoint_id, v_cp.agent_id
      );

      UPDATE public.project_files
      SET
        current_version = v_file.current_version + 1,
        content = v_prev_ver.content,
        is_deleted = v_prev_ver.is_deleted,
        deleted_at = CASE WHEN v_prev_ver.is_deleted THEN now() ELSE NULL END
      WHERE id = v_file.id;
    END IF;
  END LOOP;

  -- 4. Libera lease ativo e incrementa epoch para invalidar respostas atrasadas
  UPDATE public.projects
  SET
    active_agent_id = NULL,
    active_task_id = NULL,
    active_operation_id = NULL,
    lease_expires_at = NULL,
    lease_epoch = v_proj.lease_epoch + 1
  WHERE id = p_project_id;

  -- 5. Registra evento de auditoria
  INSERT INTO public.events (project_id, task_id, actor_type, layer, event_type, summary, metadata)
  VALUES (
    p_project_id,
    v_cp.task_id,
    'user',
    'raw',
    'rollback',
    'Rollback compensatório executado para o checkpoint ' || p_target_checkpoint_id::TEXT,
    jsonb_build_object('checkpoint_id', p_target_checkpoint_id)
  );

  RETURN jsonb_build_object('ok', true, 'checkpoint_id', p_target_checkpoint_id);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_rollback_checkpoint(UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_rollback_checkpoint(UUID, UUID, UUID) TO service_role;
