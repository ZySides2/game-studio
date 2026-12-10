import { StudioProjectState } from '@/lib/types';

/**
 * Estado inicial de demonstração (Marco 1: Pong em fatias verticais)
 * Permite validar toda a orquestração, passagem de bastão e test-harness
 * mesmo antes de cadastrar Supabase e chaves de API.
 */
export function createInitialDemoState(): StudioProjectState {
  const now = new Date().toISOString();

  const initialHtml = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <title>Pong Multi-IA</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #090d16;
      color: #e2e8f0;
      display: flex;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      font-family: system-ui, sans-serif;
      overflow: hidden;
    }
    canvas {
      border: 2px solid #334155;
      border-radius: 8px;
      background: #0f172a;
      max-width: 100%;
      height: auto;
    }
  </style>
</head>
<body>
  <canvas id="game" width="800" height="500"></canvas>
  <script type="module" src="./src/main.js"></script>
</body>
</html>`;

  const initialMainJs = `const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

const state = {
  frames: 0,
  ready: true,
};

window.__GAME_DEBUG__ = state;

function loop() {
  state.frames += 1;
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Linha central
  ctx.strokeStyle = '#1e293b';
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  ctx.moveTo(canvas.width / 2, 0);
  ctx.lineTo(canvas.width / 2, canvas.height);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = '#38bdf8';
  ctx.font = 'bold 20px monospace';
  ctx.textAlign = 'center';
  ctx.fillText('ARENA BASE PRONTA — AGUARDANDO RAQUETES E BOLA', canvas.width / 2, canvas.height / 2);

  requestAnimationFrame(loop);
}

requestAnimationFrame(loop);
`;

  return {
    id: 'proj-pong-marco1',
    name: 'Pong Multi-IA (Marco 1)',
    promptOriginal: 'Crie um jogo Pong completo em HTML5 Canvas modularizado em ES Modules, com placar e IA simples.',
    status: 'active',
    activeAgentId: null,
    activeTaskId: null,
    activeOperationId: null,
    leaseExpiresAt: null,
    leaseEpoch: 1,
    totalCostUsd: 0.0042,
    invariants: [
      'Usar ES Modules nativos (<script type="module">) sem bundler externo',
      'Canvas fixo em 800x500 com fundo #0f172a',
      'Expor estado principal em window.__GAME_DEBUG__ para o harness',
      'Zero erros de runtime no console nos primeiros 3 segundos',
    ],
    agents: [
      {
        id: 'gemini-default',
        displayName: 'Gemini 2.5 Pro',
        provider: 'google',
        modelName: 'gemini-2.5-pro',
        capabilities: ['planning', 'code', 'review'],
        isEnabled: true,
        status: 'available',
        dailyLimit: 200000,
        tokensUsed: 18500,
        reservedTokens: 0,
        costUsedUsd: 0.0021,
        cooldownUntil: null,
        lastDispatchedAt: now,
      },
      {
        id: 'claude-default',
        displayName: 'Claude Sonnet 4',
        provider: 'anthropic',
        modelName: 'claude-sonnet-4',
        capabilities: ['code', 'architecture', 'review'],
        isEnabled: true,
        status: 'available',
        dailyLimit: 200000,
        tokensUsed: 12000,
        reservedTokens: 0,
        costUsedUsd: 0.0021,
        cooldownUntil: null,
        lastDispatchedAt: null,
      },
      {
        id: 'gpt-default',
        displayName: 'GPT-4.1',
        provider: 'openai',
        modelName: 'gpt-4.1',
        capabilities: ['code', 'review', 'assets'],
        isEnabled: true,
        status: 'available',
        dailyLimit: 200000,
        tokensUsed: 6000,
        reservedTokens: 0,
        costUsedUsd: 0.0009,
        cooldownUntil: null,
        lastDispatchedAt: null,
      },
    ],
    tasks: [
      {
        id: 'task-1-arena',
        sequenceOrder: 1,
        title: 'Fatia 1: Esqueleto HTML5, Canvas e Game Loop',
        description: 'Criar index.html e src/main.js com canvas 800x500, loop 60fps e estado debug inicial.',
        dependsOn: [],
        requiredCapabilities: ['code'],
        interfaceContract: {
          'index.html': 'Canvas #game 800x500 + script type="module" src="./src/main.js"',
          'window.__GAME_DEBUG__': '{ frames: number, ready: boolean }',
        },
        acceptanceCriteria: ['Canvas visível 800x500', 'RAF >= 30fps', 'Zero erros no console'],
        status: 'completed',
        assignedAgentId: 'gemini-default',
        attemptCount: 1,
        maxAttempts: 3,
        harnessFailureCount: 0,
        maxHarnessFailures: 2,
        lastFailureSource: 'none',
        requireStrategyChange: false,
      },
      {
        id: 'task-2-paddles',
        sequenceOrder: 2,
        title: 'Fatia 2: Raquetes (Jogador + CPU) e Controles',
        description: 'Criar src/paddle.js e conectar movimento com teclado (W/S ou Setas) e IA simples na direita.',
        dependsOn: ['task-1-arena'],
        requiredCapabilities: ['code'],
        interfaceContract: {
          'src/paddle.js': 'export class Paddle { constructor(x, y, w, h, color); update(dt, targetY, canvasH); render(ctx); }',
          'window.__GAME_DEBUG__.paddles': '{ left: Paddle, right: Paddle }',
        },
        acceptanceCriteria: ['Duas raquetes renderizadas', 'Input ArrowUp/ArrowDown altera left.y'],
        status: 'pending',
        assignedAgentId: null,
        attemptCount: 0,
        maxAttempts: 3,
        harnessFailureCount: 0,
        maxHarnessFailures: 2,
        lastFailureSource: 'none',
        requireStrategyChange: false,
      },
      {
        id: 'task-3-ball',
        sequenceOrder: 3,
        title: 'Fatia 3: Física da Bola, Colisão AABB e Placar',
        description: 'Criar src/ball.js com reflexão nas bordas, colisão com raquetes e placar centralizado.',
        dependsOn: ['task-2-paddles'],
        requiredCapabilities: ['code'],
        interfaceContract: {
          'src/ball.js': 'export class Ball { constructor(w, h); update(dt, paddles, onScore); render(ctx); }',
          'window.__GAME_DEBUG__.ball': '{ x: number, y: number, vx: number, vy: number }',
        },
        acceptanceCriteria: ['Bola se move continuamente', 'Placar incrementa ao cruzar bordas laterais'],
        status: 'pending',
        assignedAgentId: null,
        attemptCount: 0,
        maxAttempts: 3,
        harnessFailureCount: 0,
        maxHarnessFailures: 2,
        lastFailureSource: 'none',
        requireStrategyChange: false,
      },
    ],
    files: [
      {
        id: 'file-index',
        path: 'index.html',
        currentVersion: 1,
        content: initialHtml,
        isDeleted: false,
        updatedByAgent: 'gemini-default',
        updatedAt: now,
      },
      {
        id: 'file-main',
        path: 'src/main.js',
        currentVersion: 1,
        content: initialMainJs,
        isDeleted: false,
        updatedByAgent: 'gemini-default',
        updatedAt: now,
      },
    ],
    fileVersions: [
      {
        id: 'ver-index-1',
        fileId: 'file-index',
        path: 'index.html',
        version: 1,
        content: initialHtml,
        isDeleted: false,
        checkpointId: 'cp-init-1',
        createdByAgent: 'gemini-default',
        createdAt: now,
      },
      {
        id: 'ver-main-1',
        fileId: 'file-main',
        path: 'src/main.js',
        version: 1,
        content: initialMainJs,
        isDeleted: false,
        checkpointId: 'cp-init-1',
        createdByAgent: 'gemini-default',
        createdAt: now,
      },
    ],
    checkpoints: [
      {
        id: 'cp-init-1',
        operationId: '00000000-0000-4000-8000-000000000001',
        taskId: 'task-1-arena',
        agentId: 'gemini-default',
        turnNumber: 1,
        leaseEpoch: 1,
        status: 'completed',
        payload: {
          operation_id: '00000000-0000-4000-8000-000000000001',
          task_id: 'task-1-arena',
          agent_id: 'gemini-default',
          lease_epoch: 1,
          status: 'completed',
          approach_strategy: 'Estrutura base modular em ES Modules com canvas 800x500 e debug global.',
          completed: ['Criado index.html', 'Criado src/main.js com game loop'],
          remaining: [],
          modified_files: [
            { path: 'index.html', action: 'create', from_version: 0, to_version: 1, summary: 'HTML base' },
            { path: 'src/main.js', action: 'create', from_version: 0, to_version: 1, summary: 'Loop principal' },
          ],
          current_state: {
            is_runnable: true,
            exposed_debug_globals: ['window.__GAME_DEBUG__.frames'],
            active_contracts: {
              'src/main.js': 'Loop 60fps ativo no canvas #game',
            },
          },
          test_result: {
            executed: true,
            passed: true,
            failure_source: 'none',
            harness_run_id: 'run-init-1',
            nonce: 'nonce_init_1',
            project_snapshot_hash: 'sha256_init_snapshot',
            tested_files: [
              { path: 'index.html', version: 1 },
              { path: 'src/main.js', version: 1 },
            ],
            fps_measured: 60,
            logs: ['[HARNESS] Boot OK', '[HARNESS] Canvas 800x500 validado'],
          },
          risks: ['Ainda sem entidades jogáveis na tela'],
          instructions_for_successor: 'Iniciar Fatia 2 criando src/paddle.js e conectando em src/main.js.',
        },
        tokensSpent: 4200,
        costUsd: 0.0042,
        createdAt: now,
      },
    ],
    events: [
      {
        id: 'evt-1',
        taskId: 'task-1-arena',
        agentId: 'gemini-default',
        actorType: 'agent',
        layer: 'raw',
        eventType: 'task_completed',
        summary: 'Gemini concluiu Fatia 1 (Esqueleto HTML5 e Game Loop) com harness aprovado.',
        createdAt: now,
      },
    ],
  };
}

/**
 * Estado de um jogo novo sem o exemplo (Fase 1).
 * Guarda o pedido na biblioteca, sem tarefas nem arquivos: o planejador
 * (Fase 4) transforma o pedido em tarefas. Os agentes existem, mas com
 * zero uso, então nenhuma bolinha de IA aparece no card até trabalharem.
 */
export function createEmptyProjectState(): StudioProjectState {
  const base = createInitialDemoState();
  const now = new Date().toISOString();
  return {
    ...base,
    status: 'active',
    activeAgentId: null,
    activeTaskId: null,
    activeOperationId: null,
    leaseExpiresAt: null,
    leaseEpoch: 1,
    totalCostUsd: 0,
    agents: base.agents.map((a) => ({
      ...a,
      tokensUsed: 0,
      costUsedUsd: 0,
      status: 'available' as const,
      lastDispatchedAt: null,
      cooldownUntil: null,
    })),
    tasks: [],
    files: [],
    fileVersions: [],
    checkpoints: [],
    events: [
      {
        id: `evt-${crypto.randomUUID()}`,
        taskId: null,
        agentId: null,
        actorType: 'system' as const,
        layer: 'raw' as const,
        eventType: 'project_created',
        summary: 'Pedido registrado. Aguardando o planejador (Fase 4) para virar tarefas.',
        createdAt: now,
      },
    ],
  };
}
