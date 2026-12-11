import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { runOnProject } from '@/lib/projects/store';
import { decideHarness, type HarnessFailureSource } from '@/lib/live/harness';
import { insertProjectMessage } from '@/lib/chat/project';
import type { EquipeTag } from '@/lib/chat/project';
import { listAgents } from '@/lib/agents/store';
import { findProviderLimit, listProviderLimits } from '@/lib/limits/store';
import type { CapacityEntry } from '@/lib/live/capacity-rank';

/**
 * POST /api/harness — o servidor decide aprovar/reprovar o turno a partir
 * do relatório que o cliente roda no iframe sandbox após cada turno.
 * Não chama modelo (sem maxDuration). A capa só é gravada quando aprovado.
 */
const FAILURE_SOURCES: HarnessFailureSource[] = [
  'none',
  'game_runtime',
  'game_assertion',
  'harness_error',
];

interface HarnessBody {
  projectId?: unknown;
  checkpointId?: unknown;
  operationId?: unknown;
  nonce?: unknown;
  passed?: unknown;
  failureSource?: unknown;
  fps?: unknown;
  logs?: unknown;
  inputResponsive?: unknown;
  inputDetail?: unknown;
  coverDataUrl?: unknown;
}

interface EquipeMsg {
  agentId: string | null;
  authorName: string;
  content: string;
  tag: EquipeTag;
}

export async function POST(req: NextRequest) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });

  let body: HarnessBody;
  try {
    body = (await req.json()) as HarnessBody;
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }
  const projectId = typeof body.projectId === 'string' ? body.projectId : '';
  const checkpointId = typeof body.checkpointId === 'string' ? body.checkpointId : '';
  if (!projectId || !checkpointId) {
    return NextResponse.json(
      { error: 'projectId e checkpointId são obrigatórios.' },
      { status: 400 }
    );
  }
  if (typeof body.passed !== 'boolean') {
    return NextResponse.json({ error: 'passed é obrigatório.' }, { status: 400 });
  }
  const failureSource: HarnessFailureSource =
    typeof body.failureSource === 'string' &&
    (FAILURE_SOURCES as string[]).includes(body.failureSource)
      ? (body.failureSource as HarnessFailureSource)
      : body.passed
        ? 'none'
        : 'game_assertion';
  const logs = Array.isArray(body.logs)
    ? body.logs.filter((l): l is string => typeof l === 'string').slice(0, 20)
    : [];
  const fps =
    typeof body.fps === 'number' && Number.isFinite(body.fps) ? Math.round(body.fps) : null;

  // Entradas de capacidade (Fase 1, item 2): a decisão do harness é pura,
  // então a ordem da escada chega pronta — ai_agents (preço, habilitado)
  // + provider_limits (contexto, saída). Sem linhas, a lista fica vazia
  // e o sucessor volta ao seletor antigo.
  let capacityEntries: CapacityEntry[] = [];
  // Agentes indisponíveis no ai_agents fresco (Fase 1, item 3 — achado da
  // auditoria): o estado é um snapshot do último turno; sem isso o bastão
  // podia ir para um agente pausado/em cooldown depois do último turno.
  let unavailableAgentIds: string[] = [];
  try {
    const [agentRows, limits] = await Promise.all([
      listAgents(ctx.supabase),
      listProviderLimits(ctx.supabase),
    ]);
    capacityEntries = agentRows.map((a) => {
      const limit = findProviderLimit(limits, a.providerKind, a.modelName, a.baseUrl);
      return {
        agentId: a.id,
        providerKind: a.providerKind,
        modelName: a.modelName,
        baseUrl: a.baseUrl,
        priceInPer1m: a.priceInPer1m,
        priceOutPer1m: a.priceOutPer1m,
        isEnabled: a.isEnabled,
        contextWindowTokens: limit?.contextWindowTokens ?? null,
        maxOutputTokens: limit?.maxOutputTokens ?? null,
      };
    });
    const nowMs = Date.now();
    unavailableAgentIds = agentRows
      .filter(
        (a) =>
          !a.isEnabled ||
          (a.cooldownUntil !== null && new Date(a.cooldownUntil).getTime() > nowMs)
      )
      .map((a) => a.id);
  } catch {
    capacityEntries = [];
    unavailableAgentIds = [];
  }

  const res = await runOnProject(projectId, async (state) => {
    const decision = decideHarness(state, {
      checkpointId,
      operationId: typeof body.operationId === 'string' ? body.operationId : null,
      nonce: typeof body.nonce === 'string' ? body.nonce : null,
      passed: body.passed as boolean,
      failureSource,
      fps,
      logs,
      inputResponsive:
        typeof body.inputResponsive === 'boolean' ? body.inputResponsive : undefined,
      inputDetail: typeof body.inputDetail === 'string' ? body.inputDetail : null,
      coverDataUrl: typeof body.coverDataUrl === 'string' ? body.coverDataUrl : null,
      capacityEntries,
      unavailableAgentIds,
    });
    return NextResponse.json({
      state: decision.state,
      message: decision.message,
      equipe: decision.equipe,
      pedidos: decision.pedidos,
      retry: decision.retry,
      coverDataUrl: decision.coverDataUrl,
    });
  });

  if (!res.ok) return res;

  let data: {
    message?: string;
    equipe?: EquipeMsg[];
    pedidos?: string | null;
    retry?: boolean;
    coverDataUrl?: string | null;
  };
  try {
    data = (await res.clone().json()) as typeof data;
  } catch {
    return res;
  }

  // Mensagens da Equipe / Pedidos e capa só depois do estado salvo.
  try {
    for (const m of data.equipe ?? []) {
      await insertProjectMessage(ctx.supabase, ctx.user.id, projectId, 'equipe', {
        authorType: m.agentId ? 'agent' : 'system',
        agentId: m.agentId,
        authorName: m.authorName,
        content: m.content,
        meta: { tag: m.tag },
      });
    }
    if (data.pedidos) {
      await insertProjectMessage(ctx.supabase, ctx.user.id, projectId, 'pedidos', {
        authorType: 'system',
        authorName: 'Sistema',
        content: data.pedidos,
      });
    }
    if (data.coverDataUrl) {
      const { error } = await ctx.supabase
        .from('studio_projects')
        .update({ cover_data_url: data.coverDataUrl })
        .eq('id', projectId);
      if (error) console.error('[harness] falha ao gravar capa:', error.message);
    }
  } catch (error) {
    console.error('[harness] falha ao gravar mensagens/capa:', error instanceof Error ? error.message : error);
  }

  return NextResponse.json({
    ok: true,
    message: data.message,
    retry: data.retry ?? false,
  });
}
