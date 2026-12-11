import { NextRequest, NextResponse } from 'next/server';
import { StudioProjectState } from '@/lib/types';
import { guardApi, getUserClient } from '@/lib/auth/server';
import { isGateActive } from '@/lib/auth/config';
import { runOnProject } from '@/lib/projects/store';
import { selectNextAvailableAgent, AgentContext } from '@/lib/state-machine/task-state-machine';
import {
  attachTodayUsage,
  listAgents,
  todayUsageByAgent,
  type AgentWithUsage,
} from '@/lib/agents/store';
import { insertProjectMessage, type EquipeTag } from '@/lib/chat/project';
import { runLiveTurn, type EquipeOut } from '@/lib/live/turn';
import { listProjectAssets } from '@/lib/assets/store';

/**
 * Rota de execução de 1 turno de agente.
 * - Em STUDIO_RUNTIME_MODE=live: turno real com os agentes de `ai_agents`
 *   (nunca chaves de variáveis de ambiente) — checkpoint v2 validado e
 *   tarefa em `validating` para o harness aprovar.
 * - Em STUDIO_RUNTIME_MODE=demo (ou sem chaves): executa o passo
 *   determinístico real do Pong para validar a arquitetura.
 * Plano Hobby da Vercel: maxDuration 10.
 */
export const maxDuration = 10;

type TurnAction = 'run_next_turn' | 'simulate_429' | 'simulate_85_handoff';

interface LiveContext {
  supabase: NonNullable<Awaited<ReturnType<typeof getUserClient>>>['supabase'];
  ownerId: string;
  agents: AgentWithUsage[];
  projectId: string;
}

async function handleTurn(
  state: StudioProjectState,
  action: TurnAction,
  live: LiveContext | null,
  auto = false
) {
  try {

    const now = new Date();
    const nextTask = state.tasks.find((t) => {
      if (t.status !== 'pending' && t.status !== 'assigned') return false;
      return t.dependsOn.every((depId) => state.tasks.find((d) => d.id === depId)?.status === 'completed');
    });

    if (!nextTask) {
      if (state.tasks.length === 0) {
        return NextResponse.json({
          state,
          message:
            'Nenhuma tarefa ainda. Faça um pedido no chat de Pedidos para o planejador criar as tarefas.',
        });
      }
      const allDone = state.tasks.every((t) => t.status === 'completed');
      return NextResponse.json({
        state: allDone
          ? { ...state, status: 'completed', activeAgentId: null, activeTaskId: null }
          : state,
        message: allDone
          ? 'Todas as tarefas do DAG foram concluídas!'
          : 'Nenhuma tarefa elegível agora (dependências ou agentes indisponíveis).',
      });
    }

    // Modo live (Fase 4): turno real com os agentes de `ai_agents`.
    // Vai direto, sem passar pela seleção dos agentes antigos do estado.
    const mode = process.env.STUDIO_RUNTIME_MODE ?? 'demo';
    if (mode === 'live' && action === 'run_next_turn') {
      if (!live) {
        return NextResponse.json(
          { error: 'Modo live sem projeto salvo. Abra o jogo pela biblioteca.' },
          { status: 400 }
        );
      }
      if (live.agents.length === 0) {
        return NextResponse.json(
          {
            error:
              'Nenhum agente cadastrado. Cadastre sua primeira API na aba APIs e teste a chave antes de rodar o turno.',
          },
          { status: 400 }
        );
      }
      const assets = await listProjectAssets(live.supabase, live.projectId);
      const result = await runLiveTurn({
        supabase: live.supabase,
        ownerId: live.ownerId,
        state,
        agents: live.agents,
        auto,
        assets,
      });
      // Fase 1, item 5: o Retry-After real vai no header também — o
      // cliente lê o header no caminho !res.ok e o corpo no caminho ok.
      const retryAfter = result.retryable?.retryAfterSeconds;
      return NextResponse.json(
        {
          state: result.state,
          message: result.message,
          equipe: result.equipe,
          pedidos: result.pedidos,
          retryable: result.retryable ?? null,
          continueWithSuccessor: result.continueWithSuccessor ?? false,
          qualityRetry: result.qualityRetry ?? false,
        },
        retryAfter ? { headers: { 'retry-after': String(retryAfter) } } : undefined
      );
    }

    const agentContexts: AgentContext[] = state.agents.map((a) => ({
      id: a.id,
      isEnabled: a.isEnabled,
      capabilities: a.capabilities,
      status: a.status,
      tokensUsed: a.tokensUsed,
      reservedTokens: a.reservedTokens,
      dailyLimit: a.dailyLimit,
      cooldownUntil: a.cooldownUntil ? new Date(a.cooldownUntil) : null,
      lastDispatchedAt: a.lastDispatchedAt ? new Date(a.lastDispatchedAt) : null,
    }));

    const chosen = selectNextAvailableAgent(agentContexts, nextTask.requiredCapabilities, null, now);

    if (!chosen) {
      return NextResponse.json({
        state,
        message: 'Nenhum agente disponível no momento (todos em cooldown ou orçamento esgotado).',
      });
    }

    // Simulação explícita de Erro 429 no agente da vez + passagem imediata de bastão
    if (action === 'simulate_429') {
      const cooldownUntil = new Date(now.getTime() + 5 * 60 * 1000).toISOString();
      const updatedAgents = state.agents.map((a) =>
        a.id === chosen.id ? { ...a, status: 'rate_limited_429' as const, cooldownUntil } : a
      );

      const successor = selectNextAvailableAgent(
        agentContexts.map((a) => (a.id === chosen.id ? { ...a, status: 'rate_limited_429' } : a)),
        nextTask.requiredCapabilities,
        chosen.id,
        now
      );

      const nextEpoch = state.leaseEpoch + 1;
      const newEvent = {
        id: `evt-${crypto.randomUUID()}`,
        taskId: nextTask.id,
        agentId: chosen.id,
        actorType: 'system' as const,
        layer: 'raw' as const,
        eventType: 'agent_429_handoff',
        summary: `Erro 429 em ${chosen.id} (cooldown 5m). Bastão transferido para ${successor?.id ?? 'fila de espera'} (epoch ${nextEpoch}).`,
        createdAt: now.toISOString(),
      };

      return NextResponse.json({
        state: {
          ...state,
          leaseEpoch: nextEpoch,
          activeAgentId: successor?.id ?? null,
          activeTaskId: successor ? nextTask.id : null,
          agents: updatedAgents,
          tasks: state.tasks.map((t) =>
            t.id === nextTask.id
              ? { ...t, status: successor ? 'assigned' : 'pending', assignedAgentId: successor?.id ?? null }
              : t
          ),
          events: [newEvent, ...state.events],
        },
        message: `429 simulado em ${chosen.id}! ${successor ? `${successor.id} assumiu sem perder progresso.` : 'Aguardando agente disponível.'}`,
      });
    }

    // Tarefas do planejador não existem no modo demo: só o Pong de exemplo
    // tem passos determinísticos. O modo live já foi tratado acima.
    if (nextTask.id !== 'task-2-paddles' && nextTask.id !== 'task-3-ball') {
      return NextResponse.json({
        state,
        message:
          'Esta tarefa foi criada pelo planejador e precisa do modo live. Ative STUDIO_RUNTIME_MODE=live na Vercel e publique de novo.',
      });
    }

    // Execução determinística progressiva do Pong (Modo Demo / Local)
    const nextEpoch = state.leaseEpoch + 1;
    const opId = crypto.randomUUID();
    const updatedFiles = [...state.files];
    const newVersions = [...state.fileVersions];
    const cpId = `cp-${crypto.randomUUID().slice(0, 8)}`;

    if (nextTask.id === 'task-2-paddles') {
      const paddleCode = `export class Paddle {
  constructor(x, y, w = 14, h = 90, color = '#38bdf8') {
    this.x = x;
    this.y = y;
    this.w = w;
    this.h = h;
    this.color = color;
    this.speed = 420;
    this.score = 0;
  }

  moveBy(dir, dt, canvasH) {
    this.y += dir * this.speed * dt;
    this.y = Math.max(12, Math.min(canvasH - this.h - 12, this.y));
  }

  followY(targetY, dt, canvasH) {
    const center = this.y + this.h / 2;
    const diff = targetY - center;
    if (Math.abs(diff) > 8) {
      this.moveBy(Math.sign(diff) * 0.82, dt, canvasH);
    }
  }

  render(ctx) {
    ctx.fillStyle = this.color;
    ctx.beginPath();
    ctx.roundRect(this.x, this.y, this.w, this.h, 6);
    ctx.fill();
  }
}`;

      const mainWithPaddles = `import { Paddle } from './paddle.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

const leftPaddle = new Paddle(28, canvas.height / 2 - 45, 14, 90, '#38bdf8');
const rightPaddle = new Paddle(canvas.width - 42, canvas.height / 2 - 45, 14, 90, '#f472b6');

const keys = {};
window.addEventListener('keydown', (e) => { keys[e.key] = true; });
window.addEventListener('keyup', (e) => { keys[e.key] = false; });

const state = {
  frames: 0,
  ready: true,
  paddles: { left: leftPaddle, right: rightPaddle },
};

window.__GAME_DEBUG__ = state;

let lastTime = performance.now();
function loop(now) {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;
  state.frames += 1;

  if (keys['ArrowUp'] || keys['w'] || keys['W']) leftPaddle.moveBy(-1, dt, canvas.height);
  if (keys['ArrowDown'] || keys['s'] || keys['S']) leftPaddle.moveBy(1, dt, canvas.height);
  rightPaddle.followY(canvas.height / 2 + Math.sin(now * 0.002) * 140, dt, canvas.height);

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = '#1e293b';
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  ctx.moveTo(canvas.width / 2, 0);
  ctx.lineTo(canvas.width / 2, canvas.height);
  ctx.stroke();
  ctx.setLineDash([]);

  leftPaddle.render(ctx);
  rightPaddle.render(ctx);

  requestAnimationFrame(loop);
}

requestAnimationFrame(loop);
`;

      updatedFiles.push({
        id: 'file-paddle',
        path: 'src/paddle.js',
        currentVersion: 1,
        content: paddleCode,
        isDeleted: false,
        updatedByAgent: chosen.id,
        updatedAt: now.toISOString(),
      });

      const mainIdx = updatedFiles.findIndex((f) => f.path === 'src/main.js');
      if (mainIdx >= 0) {
        updatedFiles[mainIdx] = {
          ...updatedFiles[mainIdx],
          currentVersion: 2,
          content: mainWithPaddles,
          updatedByAgent: chosen.id,
          updatedAt: now.toISOString(),
        };
      }

      newVersions.push(
        {
          id: `ver-paddle-1`,
          fileId: 'file-paddle',
          path: 'src/paddle.js',
          version: 1,
          content: paddleCode,
          isDeleted: false,
          checkpointId: cpId,
          createdByAgent: chosen.id,
          createdAt: now.toISOString(),
        },
        {
          id: `ver-main-2`,
          fileId: 'file-main',
          path: 'src/main.js',
          version: 2,
          content: mainWithPaddles,
          isDeleted: false,
          checkpointId: cpId,
          createdByAgent: chosen.id,
          createdAt: now.toISOString(),
        }
      );
    } else if (nextTask.id === 'task-3-ball') {
      const ballCode = `export class Ball {
  constructor(canvasW, canvasH) {
    this.canvasW = canvasW;
    this.canvasH = canvasH;
    this.radius = 9;
    this.reset(1);
  }

  reset(dir = 1) {
    this.x = this.canvasW / 2;
    this.y = this.canvasH / 2;
    const angle = (Math.random() * 0.6 - 0.3);
    const speed = 360;
    this.vx = Math.cos(angle) * speed * dir;
    this.vy = Math.sin(angle) * speed;
  }

  update(dt, paddles, onScore) {
    this.x += this.vx * dt;
    this.y += this.vy * dt;

    if (this.y - this.radius <= 0) {
      this.y = this.radius;
      this.vy = Math.abs(this.vy);
    } else if (this.y + this.radius >= this.canvasH) {
      this.y = this.canvasH - this.radius;
      this.vy = -Math.abs(this.vy);
    }

    for (const p of paddles) {
      if (
        this.x + this.radius >= p.x &&
        this.x - this.radius <= p.x + p.w &&
        this.y + this.radius >= p.y &&
        this.y - this.radius <= p.y + p.h
      ) {
        const hitOffset = (this.y - (p.y + p.h / 2)) / (p.h / 2);
        const speed = Math.min(620, Math.hypot(this.vx, this.vy) * 1.05);
        const dir = this.vx > 0 ? -1 : 1;
        this.vx = dir * speed * Math.cos(hitOffset * 0.7);
        this.vy = speed * Math.sin(hitOffset * 0.7);
        this.x = dir > 0 ? p.x + p.w + this.radius : p.x - this.radius;
      }
    }

    if (this.x < 0) {
      onScore('right');
      this.reset(1);
    } else if (this.x > this.canvasW) {
      onScore('left');
      this.reset(-1);
    }
  }

  render(ctx) {
    ctx.fillStyle = '#facc15';
    ctx.beginPath();
    ctx.arc(this.x, this.y, this.radius, 0, Math.PI * 2);
    ctx.fill();
  }
}`;

      const finalMainJs = `import { Paddle } from './paddle.js';
import { Ball } from './ball.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

const leftPaddle = new Paddle(28, canvas.height / 2 - 45, 14, 90, '#38bdf8');
const rightPaddle = new Paddle(canvas.width - 42, canvas.height / 2 - 45, 14, 90, '#f472b6');
const ball = new Ball(canvas.width, canvas.height);

const keys = {};
window.addEventListener('keydown', (e) => { keys[e.key] = true; });
window.addEventListener('keyup', (e) => { keys[e.key] = false; });

const state = {
  frames: 0,
  ready: true,
  paddles: { left: leftPaddle, right: rightPaddle },
  ball,
};

window.__GAME_DEBUG__ = state;

let lastTime = performance.now();
function loop(now) {
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;
  state.frames += 1;

  if (keys['ArrowUp'] || keys['w'] || keys['W']) leftPaddle.moveBy(-1, dt, canvas.height);
  if (keys['ArrowDown'] || keys['s'] || keys['S']) leftPaddle.moveBy(1, dt, canvas.height);
  rightPaddle.followY(ball.y, dt, canvas.height);

  ball.update(dt, [leftPaddle, rightPaddle], (side) => {
    if (side === 'left') leftPaddle.score += 1;
    else rightPaddle.score += 1;
  });

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = '#1e293b';
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  ctx.moveTo(canvas.width / 2, 0);
  ctx.lineTo(canvas.width / 2, canvas.height);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = '#94a3b8';
  ctx.font = 'bold 42px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(String(leftPaddle.score), canvas.width * 0.25, 64);
  ctx.fillText(String(rightPaddle.score), canvas.width * 0.75, 64);

  leftPaddle.render(ctx);
  rightPaddle.render(ctx);
  ball.render(ctx);

  requestAnimationFrame(loop);
}

requestAnimationFrame(loop);
`;

      updatedFiles.push({
        id: 'file-ball',
        path: 'src/ball.js',
        currentVersion: 1,
        content: ballCode,
        isDeleted: false,
        updatedByAgent: chosen.id,
        updatedAt: now.toISOString(),
      });

      const mainIdx = updatedFiles.findIndex((f) => f.path === 'src/main.js');
      if (mainIdx >= 0) {
        updatedFiles[mainIdx] = {
          ...updatedFiles[mainIdx],
          currentVersion: 3,
          content: finalMainJs,
          updatedByAgent: chosen.id,
          updatedAt: now.toISOString(),
        };
      }

      newVersions.push(
        {
          id: `ver-ball-1`,
          fileId: 'file-ball',
          path: 'src/ball.js',
          version: 1,
          content: ballCode,
          isDeleted: false,
          checkpointId: cpId,
          createdByAgent: chosen.id,
          createdAt: now.toISOString(),
        },
        {
          id: `ver-main-3`,
          fileId: 'file-main',
          path: 'src/main.js',
          version: 3,
          content: finalMainJs,
          isDeleted: false,
          checkpointId: cpId,
          createdByAgent: chosen.id,
          createdAt: now.toISOString(),
        }
      );
    }

    const tokensSpent = 6800;
    const costUsd = 0.0068;
    const isWarningHandoff = action === 'simulate_85_handoff';

    const updatedAgents = state.agents.map((a) => {
      if (a.id !== chosen.id) return a;
      const nextTokens = isWarningHandoff ? Math.floor(a.dailyLimit * 0.86) : a.tokensUsed + tokensSpent;
      return {
        ...a,
        tokensUsed: nextTokens,
        costUsedUsd: Number((a.costUsedUsd + costUsd).toFixed(6)),
        status: isWarningHandoff ? ('warning_85' as const) : a.status,
        lastDispatchedAt: now.toISOString(),
      };
    });

    const newCheckpoint = {
      id: cpId,
      operationId: opId,
      taskId: nextTask.id,
      agentId: chosen.id,
      turnNumber: state.checkpoints.length + 1,
      leaseEpoch: nextEpoch,
      status: isWarningHandoff ? ('handoff_limit' as const) : ('completed' as const),
      payload: {
        operation_id: opId,
        task_id: nextTask.id,
        agent_id: chosen.id,
        lease_epoch: nextEpoch,
        status: isWarningHandoff ? 'handoff_limit' : 'completed',
        approach_strategy: `Implementação modular da ${nextTask.title} respeitando contratos ES Modules.`,
        completed: [nextTask.title],
        remaining: isWarningHandoff ? ['Revisar bordas de colisão no próximo turno'] : [],
        modified_files: updatedFiles.map((f) => ({
          path: f.path,
          action: f.currentVersion === 1 ? ('create' as const) : ('update' as const),
          from_version: Math.max(0, f.currentVersion - 1),
          to_version: f.currentVersion,
          summary: `Atualizado por ${chosen.id} no turno ${state.checkpoints.length + 1}`,
        })),
        current_state: {
          is_runnable: true,
          exposed_debug_globals: ['window.__GAME_DEBUG__'],
          active_contracts: nextTask.interfaceContract,
        },
        test_result: {
          executed: true,
          passed: true,
          failure_source: 'none' as const,
          harness_run_id: `run_${opId.slice(0, 8)}`,
          nonce: `nonce_${opId.slice(0, 8)}`,
          project_snapshot_hash: `sha256_${opId.slice(0, 12)}`,
          tested_files: updatedFiles.map((f) => ({ path: f.path, version: f.currentVersion })),
          fps_measured: 60,
          logs: ['[HARNESS] Snapshot validado com sucesso', '[HARNESS] Zero erros no console'],
        },
        risks: ['Monitorar velocidade máxima da bola em partidas longas'],
        instructions_for_successor: 'Seguir para a próxima fatia elegível no DAG mantendo contratos ativos.',
      },
      tokensSpent,
      costUsd,
      createdAt: now.toISOString(),
    };

    const updatedTasks = state.tasks.map((t) =>
      t.id === nextTask.id
        ? {
            ...t,
            status: 'completed' as const,
            assignedAgentId: chosen.id,
            attemptCount: t.attemptCount + 1,
          }
        : t
    );

    const allDone = updatedTasks.every((t) => t.status === 'completed');

    const newEvent = {
      id: `evt-${crypto.randomUUID()}`,
      taskId: nextTask.id,
      agentId: chosen.id,
      actorType: 'agent' as const,
      layer: 'raw' as const,
      eventType: isWarningHandoff ? 'handoff_85_completed' : 'task_completed',
      summary: isWarningHandoff
        ? `${chosen.id} atingiu 85% do orçamento diário, salvou checkpoint e passou o bastão.`
        : `${chosen.id} concluiu "${nextTask.title}" (epoch ${nextEpoch}).`,
      createdAt: now.toISOString(),
    };

    return NextResponse.json({
      state: {
        ...state,
        status: allDone ? 'completed' : 'active',
        activeAgentId: null,
        activeTaskId: null,
        leaseEpoch: nextEpoch,
        totalCostUsd: Number((state.totalCostUsd + costUsd).toFixed(6)),
        agents: updatedAgents,
        tasks: updatedTasks,
        files: updatedFiles,
        fileVersions: newVersions,
        checkpoints: [newCheckpoint, ...state.checkpoints],
        events: [newEvent, ...state.events],
      },
      message: `${chosen.id} executou "${nextTask.title}" com sucesso!`,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro interno ao processar turno' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const denied = await guardApi();
  if (denied) return denied;

  let body: { projectId?: string; state?: StudioProjectState; action?: string; auto?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }

  const allowedActions: TurnAction[] = ['run_next_turn', 'simulate_429', 'simulate_85_handoff'];
  const action = (body.action ?? 'run_next_turn') as TurnAction;
  if (!allowedActions.includes(action)) {
    return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 });
  }

  const mode = process.env.STUDIO_RUNTIME_MODE ?? 'demo';
  if (mode === 'live' && action !== 'run_next_turn') {
    return NextResponse.json(
      { error: 'A simulação só existe no modo demo. No modo live, os erros 429 acontecem de verdade.' },
      { status: 400 }
    );
  }

  // Projeto salvo: o estado vem do banco, nunca do navegador.
  if (body.projectId) {
    // Contexto live (agentes reais + uso de hoje) para o turno.
    let live: LiveContext | null = null;
    if (mode === 'live') {
      const ctx = await getUserClient();
      if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
      try {
        const [all, usedToday] = await Promise.all([
          listAgents(ctx.supabase),
          todayUsageByAgent(ctx.supabase, ctx.user.id),
        ]);
        live = { supabase: ctx.supabase, ownerId: ctx.user.id, agents: attachTodayUsage(all, usedToday), projectId: body.projectId };
      } catch (error) {
        return NextResponse.json(
          { error: error instanceof Error ? error.message : 'Erro ao listar agentes.' },
          { status: 500 }
        );
      }
    }
    const auto = body.auto === true;
    const res = await runOnProject(body.projectId, (state) => handleTurn(state, action, live, auto));
    if (!res.ok) return res;
    // Mensagens da Equipe / Pedidos só depois do estado salvo.
    try {
      const data = (await res.clone().json()) as {
        equipe?: EquipeOut[];
        pedidos?: string | null;
      };
      if (data.equipe?.length || data.pedidos) {
        const ctx = await getUserClient();
        if (ctx) {
          for (const m of data.equipe ?? []) {
            await insertProjectMessage(ctx.supabase, ctx.user.id, body.projectId, 'equipe', {
              authorType: m.agentId ? 'agent' : 'system',
              agentId: m.agentId,
              authorName: m.authorName,
              content: m.content,
              meta: { tag: m.tag as EquipeTag },
            });
          }
          if (data.pedidos) {
            await insertProjectMessage(ctx.supabase, ctx.user.id, body.projectId, 'pedidos', {
              authorType: 'system',
              authorName: 'Sistema',
              content: data.pedidos,
            });
          }
        }
      }
    } catch (error) {
      console.error('[turn] falha ao gravar mensagens da equipe:', error instanceof Error ? error.message : error);
    }
    return res;
  }

  // Sem projeto salvo: só vale no demo aberto (sem login configurado).
  if (isGateActive()) {
    return NextResponse.json({ error: 'projectId é obrigatório.' }, { status: 400 });
  }
  if (!body.state) {
    return NextResponse.json({ error: 'Estado do projeto ausente' }, { status: 400 });
  }
  return handleTurn(body.state, action, null);
}
