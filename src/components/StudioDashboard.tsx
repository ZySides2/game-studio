'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { StudioProjectState } from '@/lib/types';
import { createInitialDemoState } from '@/lib/demo-seed';
import { GamePreviewSandbox } from '@/components/GamePreviewSandbox';
import { PedidosChat } from '@/components/PedidosChat';
import { EquipeChat } from '@/components/EquipeChat';
import { agentColor } from '@/lib/agents/colors';
import {
  Play,
  AlertOctagon,
  BatteryWarning,
  Undo2,
  RotateCcw,
  ArrowLeft,
  Cpu,
  FileCode2,
  ListChecks,
  Gamepad2,
  DollarSign,
  MessagesSquare,
  Users,
} from 'lucide-react';

type MobileTab = 'preview' | 'pedidos' | 'equipe' | 'tasks' | 'files';

interface StudioDashboardProps {
  /** Quando existe, o projeto está salvo no Supabase e o servidor guarda o estado. */
  projectId?: string;
  initialState?: StudioProjectState;
  runtimeMode?: 'demo' | 'live';
  /** true quando há ao menos um agente cadastrado em `ai_agents`. */
  hasAgents?: boolean;
}

export function StudioDashboard({
  projectId,
  initialState,
  runtimeMode = 'demo',
  hasAgents = false,
}: StudioDashboardProps) {
  const [state, setState] = useState<StudioProjectState>(
    () => initialState ?? createInitialDemoState()
  );
  const [activeTab, setActiveTab] = useState<MobileTab>('preview');
  const [selectedFilePath, setSelectedFilePath] = useState<string>('src/main.js');
  const [loading, setLoading] = useState(false);
  const [chatRefresh, setChatRefresh] = useState(0);
  const [banner, setBanner] = useState<string | null>(
    projectId
      ? runtimeMode === 'live'
        ? 'Projeto salvo. Cada turno é gravado no banco: pode fechar e voltar depois. (Modo live: as IAs cadastradas constroem o jogo.)'
        : 'Projeto salvo. Cada turno é gravado no banco: pode fechar e voltar depois. (Modo demo: o jogo ainda é o Pong de exemplo.)'
      : 'Modo Demo ativo: execute turnos para ver Gemini, Claude e GPT construírem o Pong e alternarem sob erro 429.'
  );

  // Tarefa aguardando o harness: o sandbox testa e o servidor decide.
  const validatingTask = state.tasks.find((t) => t.status === 'validating');
  const pendingHarness = validatingTask
    ? (() => {
        const checkpoint = [...state.checkpoints]
          .reverse()
          .find(
            (c) => c.taskId === validatingTask.id && c.status === 'ready_for_validation'
          );
        return checkpoint
          ? {
              checkpointId: checkpoint.id,
              taskId: validatingTask.id,
              operationId: checkpoint.operationId,
            }
          : null;
      })()
    : null;

  async function reloadFromServer() {
    if (!projectId) return;
    const res = await fetch(`/api/projects/${projectId}`);
    if (res.ok) {
      const data = await res.json();
      if (data.state) setState(data.state);
    }
  }

  async function triggerTurn(action: 'run_next_turn' | 'simulate_429' | 'simulate_85_handoff') {
    setLoading(true);
    try {
      const res = await fetch('/api/turn', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(projectId ? { projectId, action } : { state, action }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner(`Erro: ${data.error ?? 'Falha na operação'}`);
        if (res.status === 409) await reloadFromServer();
        return;
      }
      if (data.state) {
        setState(data.state);
      }
      if (data.message) {
        setBanner(data.message);
      }
      if (projectId) setChatRefresh((k) => k + 1);
      // Turno live aprovado pelo agente: o harness testa no Preview.
      if (
        data.state &&
        (data.state.tasks as { status?: string }[]).some((t) => t.status === 'validating')
      ) {
        setActiveTab('preview');
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleHarnessDone() {
    await reloadFromServer();
    setChatRefresh((k) => k + 1);
  }

  async function handleRollback() {
    setLoading(true);
    try {
      const res = await fetch('/api/rollback', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(projectId ? { projectId } : { state }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBanner(`Erro no rollback: ${data.error}`);
        if (res.status === 409) await reloadFromServer();
        return;
      }
      setState(data.state);
      setBanner(data.message);
    } finally {
      setLoading(false);
    }
  }

  function handleResetDemo() {
    const fresh = createInitialDemoState();
    setState(fresh);
    setSelectedFilePath('src/main.js');
    setBanner('Projeto reiniciado para o estado inicial da Fatia 1.');
  }

  const visibleFiles = state.files.filter((f) => !f.isDeleted);
  const currentFile = visibleFiles.find((f) => f.path === selectedFilePath) ?? visibleFiles[0];

  const activeAgent =
    state.agents.find((a) => a.id === state.activeAgentId) ??
    state.agents.find(
      (a) =>
        state.tasks.find((t) => t.status === 'in_progress')?.assignedAgentId === a.id
    ) ??
    null;

  const hasTasks = state.tasks.length > 0;
  const doneTasks = state.tasks.filter((t) => t.status === 'completed').length;

  const tabButton = (tab: MobileTab, label: string, icon: React.ReactNode, extra?: string) => (
    <button
      onClick={() => setActiveTab(tab)}
      className={`flex flex-col items-center justify-center gap-0.5 rounded-lg py-2 font-medium sm:flex-row sm:gap-1.5 ${
        activeTab === tab ? 'bg-elevated text-neon-cyan' : 'text-muted'
      }`}
    >
      {icon}
      <span>
        {label} {extra}
      </span>
    </button>
  );

  return (
    <div className="min-h-screen bg-base pb-28 text-ink">
      {/* Cabeçalho compacto Mobile-First */}
      <header className="sticky top-0 z-20 border-b border-line bg-base/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              {projectId && (
                <Link
                  href="/"
                  title="Voltar aos jogos"
                  className="rounded-lg border border-line bg-surface p-1.5 text-muted hover:bg-elevated"
                >
                  <ArrowLeft className="h-4 w-4" />
                </Link>
              )}
              <Gamepad2 className="h-5 w-5 text-neon-cyan" />
              <h1 className="font-display text-base font-bold tracking-wide">{state.name}</h1>
              <span className="rounded-full bg-elevated px-2 py-0.5 font-mono text-[11px] text-neon-cyan">
                epoch #{state.leaseEpoch}
              </span>
            </div>
            <p className="line-clamp-1 text-xs text-muted">{state.promptOriginal}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className="flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs"
              title="Agente trabalhando agora"
            >
              <span
                className={`h-2 w-2 rounded-full ${activeAgent ? 'animate-pulse bg-success' : 'bg-muted'}`}
              />
              <span className="text-muted">
                {activeAgent ? activeAgent.displayName : 'Ninguém trabalhando agora'}
              </span>
            </div>
            <div className="flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs">
              <DollarSign className="h-3.5 w-3.5 text-success" />
              <span className="font-mono font-semibold text-success">
                ${state.totalCostUsd.toFixed(4)}
              </span>
              <span className="text-muted">sessão</span>
            </div>
            {!projectId && (
              <button
                onClick={handleResetDemo}
                title="Reiniciar Demo"
                className="rounded-lg border border-line bg-surface p-2 text-muted hover:bg-elevated"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-4 px-4 pt-4">
        {/* Banner de status */}
        {banner && (
          <div className="rounded-xl border border-neon-cyan/30 bg-neon-cyan/5 px-3.5 py-2.5 text-xs text-ink">
            {banner}
          </div>
        )}

        {/* Faixa de Agentes (Expediente e Orçamento em Tempo Real) */}
        <section className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {state.agents.map((agent) => {
            const pct = Math.min(100, Math.round((agent.tokensUsed / agent.dailyLimit) * 100));
            const statusColor =
              agent.status === 'available'
                ? 'border-success/40 bg-success/10 text-success'
                : agent.status === 'warning_85'
                  ? 'border-warn/40 bg-warn/10 text-warn'
                  : 'border-danger/40 bg-danger/10 text-danger';

            return (
              <div key={agent.id} className="rounded-2xl border border-line bg-surface/80 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: agentColor(agent.provider, agent.displayName) }}
                    />
                    <Cpu className="h-4 w-4 text-muted" />
                    <span className="text-xs font-semibold">{agent.displayName}</span>
                  </div>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusColor}`}
                  >
                    {agent.status}
                  </span>
                </div>

                <div className="mt-2">
                  <div className="mb-1 flex justify-between text-[11px] text-muted">
                    <span>
                      {agent.tokensUsed.toLocaleString()} / {agent.dailyLimit.toLocaleString()}{' '}
                      tokens
                    </span>
                    <span>{pct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                    <div
                      className={`h-full rounded-full transition-all ${
                        pct >= 85
                          ? 'bg-warn'
                          : 'bg-gradient-to-r from-neon-cyan to-neon-violet'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </section>

        {/* Controles Principais de Turno, Simulação 429 e Rollback */}
        {hasTasks ? (
          <section className="flex flex-wrap gap-2">
            <button
              disabled={loading || state.status === 'completed'}
              onClick={() => triggerTurn('run_next_turn')}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-neon-cyan to-neon-violet px-4 py-2.5 text-xs font-bold text-base hover:opacity-90 disabled:opacity-40 sm:flex-none"
            >
              <Play className="h-4 w-4" />
              Executar Próximo Turno
            </button>

            {runtimeMode === 'demo' && (
              <>
                <button
                  disabled={loading || state.status === 'completed'}
                  onClick={() => triggerTurn('simulate_429')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-danger/50 bg-danger/10 px-3 py-2.5 text-xs font-semibold text-danger hover:bg-danger/20 disabled:opacity-40"
                >
                  <AlertOctagon className="h-4 w-4" />
                  Simular Erro 429
                </button>

                <button
                  disabled={loading || state.status === 'completed'}
                  onClick={() => triggerTurn('simulate_85_handoff')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-warn/50 bg-warn/10 px-3 py-2.5 text-xs font-semibold text-warn hover:bg-warn/20 disabled:opacity-40"
                >
                  <BatteryWarning className="h-4 w-4" />
                  Passagem 85%
                </button>
              </>
            )}

            <button
              disabled={loading || state.checkpoints.length <= 1}
              onClick={handleRollback}
              className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-surface px-3 py-2.5 text-xs font-semibold text-ink hover:bg-elevated disabled:opacity-40"
            >
              <Undo2 className="h-4 w-4 text-muted" />
              Desfazer Turno
            </button>
          </section>
        ) : (
          <section className="rounded-2xl border border-dashed border-line bg-surface/60 p-4 text-sm text-muted">
            <span className="font-semibold text-ink">Nenhuma tarefa ainda.</span> Faça um
            pedido na aba Pedidos e o planejador transforma o pedido em tarefas para as
            IAs construírem.
          </section>
        )}

        {/* Sem agentes no modo live: guia para a aba APIs */}
        {runtimeMode === 'live' && projectId && !hasAgents && (
          <section className="rounded-2xl border border-accent/40 bg-accent/10 p-4 text-sm">
            <span className="font-semibold text-ink">
              Cadastre sua primeira API para começar.
            </span>{' '}
            <span className="text-muted">
              Sem agentes cadastrados, as IAs não podem construir o jogo.
            </span>{' '}
            <Link href="/apis" className="font-semibold text-accent underline">
              Ir para APIs
            </Link>
          </section>
        )}

        {/* Navegação em Abas (Otimizada para toque no celular) */}
        <nav className="grid grid-cols-5 gap-1 rounded-xl border border-line bg-surface p-1 text-[11px] sm:text-xs">
          {tabButton('preview', 'Preview', <Gamepad2 className="h-4 w-4" />)}
          {tabButton('pedidos', 'Pedidos', <MessagesSquare className="h-4 w-4" />)}
          {tabButton('equipe', 'Equipe', <Users className="h-4 w-4" />)}
          {tabButton(
            'tasks',
            'Tarefas',
            <ListChecks className="h-4 w-4" />,
            `(${doneTasks}/${state.tasks.length})`
          )}
          {tabButton(
            'files',
            'Arquivos',
            <FileCode2 className="h-4 w-4" />,
            `(${visibleFiles.length})`
          )}
        </nav>

        {/* Conteúdo da Aba Selecionada */}
        {activeTab === 'preview' && (
          <GamePreviewSandbox
            files={state.files}
            epoch={state.leaseEpoch}
            projectId={projectId}
            pendingHarness={pendingHarness}
            onHarnessDone={handleHarnessDone}
          />
        )}

        {activeTab === 'pedidos' && (
          <section className="rounded-2xl border border-line bg-surface/80 p-4">
            {projectId ? (
              <PedidosChat projectId={projectId} refreshKey={chatRefresh} />
            ) : (
              <p className="text-sm text-muted">
                Os pedidos só existem em projetos salvos. Crie o jogo pela biblioteca.
              </p>
            )}
          </section>
        )}

        {activeTab === 'equipe' && (
          <section className="rounded-2xl border border-line bg-surface/80 p-4">
            {projectId ? (
              <EquipeChat projectId={projectId} refreshKey={chatRefresh} />
            ) : (
              <p className="text-sm text-muted">
                A equipe só existe em projetos salvos. Crie o jogo pela biblioteca.
              </p>
            )}
          </section>
        )}

        {activeTab === 'tasks' && (
          <section className="space-y-2.5">
            {state.tasks.length === 0 && (
              <p className="rounded-2xl border border-dashed border-line bg-surface/60 p-4 text-sm text-muted">
                Nenhuma tarefa ainda. Faça um pedido na aba Pedidos.
              </p>
            )}
            {state.tasks.map((task) => (
              <div
                key={task.id}
                className="rounded-2xl border border-line bg-surface/80 p-3.5 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-ink">{task.title}</h3>
                    <p className="mt-1 text-muted">{task.description}</p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      task.status === 'completed'
                        ? 'bg-success/15 text-success'
                        : task.status === 'assigned'
                          ? 'bg-neon-cyan/15 text-neon-cyan'
                          : 'bg-elevated text-muted'
                    }`}
                  >
                    {task.status}
                  </span>
                </div>

                <div className="mt-2.5 flex flex-wrap gap-2 text-[11px] text-muted">
                  <span>Agente: {task.assignedAgentId ?? 'aguardando'}</span>
                  <span>•</span>
                  <span>
                    Tentativas: {task.attemptCount}/{task.maxAttempts}
                  </span>
                </div>
              </div>
            ))}
          </section>
        )}

        {activeTab === 'files' && (
          <section className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {visibleFiles.map((file) => (
                <button
                  key={file.id}
                  onClick={() => setSelectedFilePath(file.path)}
                  className={`rounded-lg border px-3 py-1.5 font-mono text-xs ${
                    currentFile?.path === file.path
                      ? 'border-neon-cyan bg-neon-cyan/10 text-neon-cyan'
                      : 'border-line bg-surface text-muted'
                  }`}
                >
                  {file.path} (v{file.currentVersion})
                </button>
              ))}
            </div>

            {currentFile && (
              <div className="overflow-hidden rounded-2xl border border-line bg-surface">
                <div className="flex items-center justify-between border-b border-line px-3 py-2 text-[11px] text-muted">
                  <span className="font-mono">{currentFile.path}</span>
                  <span>
                    v{currentFile.currentVersion} • por {currentFile.updatedByAgent ?? 'sistema'}
                  </span>
                </div>
                <pre className="max-h-[420px] overflow-auto p-3 font-mono text-xs leading-relaxed text-ink">
                  {currentFile.content}
                </pre>
              </div>
            )}
            {visibleFiles.length === 0 && (
              <p className="rounded-2xl border border-dashed border-line bg-surface/60 p-4 text-sm text-muted">
                Nenhum arquivo ainda. Os arquivos aparecem quando as IAs começarem a construir
                o jogo.
              </p>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
