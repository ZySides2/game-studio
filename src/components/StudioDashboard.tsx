'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { StudioProjectState } from '@/lib/types';
import { createInitialDemoState } from '@/lib/demo-seed';
import { GamePreviewSandbox } from '@/components/GamePreviewSandbox';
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
  History,
  Gamepad2,
  DollarSign,
} from 'lucide-react';

type MobileTab = 'preview' | 'tasks' | 'files' | 'checkpoints';

interface StudioDashboardProps {
  /** Quando existe, o projeto está salvo no Supabase e o servidor guarda o estado. */
  projectId?: string;
  initialState?: StudioProjectState;
}

export function StudioDashboard({ projectId, initialState }: StudioDashboardProps) {
  const [state, setState] = useState<StudioProjectState>(
    () => initialState ?? createInitialDemoState()
  );
  const [activeTab, setActiveTab] = useState<MobileTab>('preview');
  const [selectedFilePath, setSelectedFilePath] = useState<string>('src/main.js');
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<string | null>(
    projectId
      ? 'Projeto salvo. Cada turno é gravado no banco: pode fechar e voltar depois. (Modo demo: o jogo ainda é o Pong de exemplo.)'
      : 'Modo Demo ativo: execute turnos para ver Gemini, Claude e GPT construírem o Pong e alternarem sob erro 429.'
  );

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
    } finally {
      setLoading(false);
    }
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

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 pb-20">
      {/* Cabeçalho compacto Mobile-First */}
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-950/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              {projectId && (
                <Link
                  href="/"
                  title="Voltar aos projetos"
                  className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800"
                >
                  <ArrowLeft className="h-4 w-4" />
                </Link>
              )}
              <Gamepad2 className="h-5 w-5 text-sky-400" />
              <h1 className="text-base font-bold tracking-tight">{state.name}</h1>
              <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-sky-300">
                epoch #{state.leaseEpoch}
              </span>
            </div>
            <p className="text-xs text-slate-400 line-clamp-1">{state.promptOriginal}</p>
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-900 px-2.5 py-1 text-xs">
              <DollarSign className="h-3.5 w-3.5 text-emerald-400" />
              <span className="font-mono font-semibold text-emerald-300">
                ${state.totalCostUsd.toFixed(4)}
              </span>
            </div>
            {!projectId && (
              <button
                onClick={handleResetDemo}
                title="Reiniciar Demo"
                className="rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-300 hover:bg-slate-800"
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
          <div className="rounded-xl border border-sky-900/60 bg-sky-950/40 px-3.5 py-2.5 text-xs text-sky-200">
            {banner}
          </div>
        )}

        {/* Faixa de Agentes (Expediente e Orçamento em Tempo Real) */}
        <section className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {state.agents.map((agent) => {
            const pct = Math.min(100, Math.round((agent.tokensUsed / agent.dailyLimit) * 100));
            const statusColor =
              agent.status === 'available'
                ? 'text-emerald-400 border-emerald-900/60 bg-emerald-950/30'
                : agent.status === 'warning_85'
                  ? 'text-amber-400 border-amber-900/60 bg-amber-950/30'
                  : 'text-rose-400 border-rose-900/60 bg-rose-950/30';

            return (
              <div
                key={agent.id}
                className="rounded-xl border border-slate-800 bg-slate-900/70 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Cpu className="h-4 w-4 text-slate-400" />
                    <span className="text-xs font-semibold">{agent.displayName}</span>
                  </div>
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusColor}`}>
                    {agent.status}
                  </span>
                </div>

                <div className="mt-2">
                  <div className="mb-1 flex justify-between text-[11px] text-slate-400">
                    <span>
                      {agent.tokensUsed.toLocaleString()} / {agent.dailyLimit.toLocaleString()} tokens
                    </span>
                    <span>{pct}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={`h-full transition-all ${
                        pct >= 85 ? 'bg-amber-400' : 'bg-sky-400'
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
        <section className="flex flex-wrap gap-2">
          <button
            disabled={loading || state.status === 'completed'}
            onClick={() => triggerTurn('run_next_turn')}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-40 sm:flex-none"
          >
            <Play className="h-4 w-4" />
            Executar Próximo Turno
          </button>

          <button
            disabled={loading || state.status === 'completed'}
            onClick={() => triggerTurn('simulate_429')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-800/70 bg-rose-950/50 px-3 py-2.5 text-xs font-semibold text-rose-200 hover:bg-rose-900/50 disabled:opacity-40"
          >
            <AlertOctagon className="h-4 w-4 text-rose-400" />
            Simular Erro 429
          </button>

          <button
            disabled={loading || state.status === 'completed'}
            onClick={() => triggerTurn('simulate_85_handoff')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-amber-800/70 bg-amber-950/50 px-3 py-2.5 text-xs font-semibold text-amber-200 hover:bg-amber-900/50 disabled:opacity-40"
          >
            <BatteryWarning className="h-4 w-4 text-amber-400" />
            Passagem 85%
          </button>

          <button
            disabled={loading || state.checkpoints.length <= 1}
            onClick={handleRollback}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-800 disabled:opacity-40"
          >
            <Undo2 className="h-4 w-4 text-slate-400" />
            Desfazer Turno
          </button>
        </section>

        {/* Navegação em Abas (Otimizada para toque no celular) */}
        <nav className="grid grid-cols-4 gap-1 rounded-xl border border-slate-800 bg-slate-900 p-1 text-xs">
          <button
            onClick={() => setActiveTab('preview')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium ${
              activeTab === 'preview' ? 'bg-slate-800 text-sky-300' : 'text-slate-400'
            }`}
          >
            <Gamepad2 className="h-3.5 w-3.5" />
            Preview
          </button>
          <button
            onClick={() => setActiveTab('tasks')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium ${
              activeTab === 'tasks' ? 'bg-slate-800 text-sky-300' : 'text-slate-400'
            }`}
          >
            <ListChecks className="h-3.5 w-3.5" />
            Tarefas ({state.tasks.filter((t) => t.status === 'completed').length}/{state.tasks.length})
          </button>
          <button
            onClick={() => setActiveTab('files')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium ${
              activeTab === 'files' ? 'bg-slate-800 text-sky-300' : 'text-slate-400'
            }`}
          >
            <FileCode2 className="h-3.5 w-3.5" />
            Arquivos ({visibleFiles.length})
          </button>
          <button
            onClick={() => setActiveTab('checkpoints')}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 font-medium ${
              activeTab === 'checkpoints' ? 'bg-slate-800 text-sky-300' : 'text-slate-400'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            Checkpoints
          </button>
        </nav>

        {/* Conteúdo da Aba Selecionada */}
        {activeTab === 'preview' && (
          <GamePreviewSandbox files={state.files} epoch={state.leaseEpoch} />
        )}

        {activeTab === 'tasks' && (
          <section className="space-y-2.5">
            {state.tasks.map((task) => (
              <div
                key={task.id}
                className="rounded-xl border border-slate-800 bg-slate-900/80 p-3.5 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-slate-100">{task.title}</h3>
                    <p className="mt-1 text-slate-400">{task.description}</p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      task.status === 'completed'
                        ? 'bg-emerald-950 text-emerald-300'
                        : task.status === 'assigned'
                          ? 'bg-sky-950 text-sky-300'
                          : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {task.status}
                  </span>
                </div>

                <div className="mt-2.5 flex flex-wrap gap-2 text-[11px] text-slate-400">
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
                      ? 'border-sky-500 bg-sky-950/50 text-sky-200'
                      : 'border-slate-800 bg-slate-900 text-slate-400'
                  }`}
                >
                  {file.path} (v{file.currentVersion})
                </button>
              ))}
            </div>

            {currentFile && (
              <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
                <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2 text-[11px] text-slate-400">
                  <span className="font-mono">{currentFile.path}</span>
                  <span>
                    v{currentFile.currentVersion} • por {currentFile.updatedByAgent ?? 'sistema'}
                  </span>
                </div>
                <pre className="max-h-[420px] overflow-auto p-3 font-mono text-xs leading-relaxed text-slate-200">
                  {currentFile.content}
                </pre>
              </div>
            )}
          </section>
        )}

        {activeTab === 'checkpoints' && (
          <section className="space-y-3">
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-3 text-xs">
              <h3 className="mb-2 font-bold text-slate-200">Diário de Eventos (Camada Raw)</h3>
              <div className="space-y-1.5">
                {state.events.map((evt) => (
                  <div
                    key={evt.id}
                    className="rounded-lg border border-slate-800/80 bg-slate-950 px-2.5 py-1.5 text-[11px] text-slate-300"
                  >
                    <span className="mr-2 font-mono text-sky-400">[{evt.eventType}]</span>
                    {evt.summary}
                  </div>
                ))}
              </div>
            </div>

            {state.checkpoints.map((cp) => (
              <div
                key={cp.id}
                className="rounded-xl border border-slate-800 bg-slate-900/80 p-3 text-xs"
              >
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-bold text-sky-300">
                    Turno #{cp.turnNumber} — {cp.agentId}
                  </span>
                  <span className="font-mono text-[11px] text-slate-400">
                    epoch #{cp.leaseEpoch} • {cp.status}
                  </span>
                </div>
                <p className="mb-2 text-slate-300">
                  <strong>Instrução ao sucessor:</strong> {cp.payload.instructions_for_successor}
                </p>
                <pre className="max-h-60 overflow-auto rounded-lg bg-slate-950 p-2.5 font-mono text-[11px] text-slate-400">
                  {JSON.stringify(cp.payload, null, 2)}
                </pre>
              </div>
            ))}
          </section>
        )}
      </main>
    </div>
  );
}
