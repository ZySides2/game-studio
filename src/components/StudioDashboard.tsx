'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { StudioProjectState } from '@/lib/types';
import { createInitialDemoState } from '@/lib/demo-seed';
import { GamePreviewSandbox } from '@/components/GamePreviewSandbox';
import { AssetsPanel } from '@/components/AssetsPanel';
import { LOOP_CRITERIA_RE } from '@/lib/harness/bundler';
import { PedidosChat } from '@/components/PedidosChat';
import { EquipeChat } from '@/components/EquipeChat';
import { postAi, isEdgeBackend } from '@/lib/ai-backend';
import { buildGameZip, triggerBlobDownload } from '@/lib/download-zip';
import type { AssetItem } from '@/lib/assets/types';
import {
  Play,
  AlertOctagon,
  BatteryWarning,
  Undo2,
  RotateCcw,
  ArrowLeft,
  FileCode2,
  ListChecks,
  Gamepad2,
  DollarSign,
  MessagesSquare,
  Users,
  Download,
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
  // Texto de trabalho em andamento (planejando, revisando, turno): aparece
  // no cabeçalho para a usuária ver que algo está acontecendo de verdade.
  const [workingNote, setWorkingNote] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(
    projectId
      ? runtimeMode === 'live'
        ? 'Projeto salvo. Cada turno é gravado no banco: pode fechar e voltar depois. (Modo live: as IAs cadastradas constroem o jogo.)'
        : 'Projeto salvo. Cada turno é gravado no banco: pode fechar e voltar depois. (Modo demo: o jogo ainda é o Pong de exemplo.)'
      : 'Modo Demo ativo: execute turnos para ver Gemini, Claude e GPT construírem o Pong e alternarem sob erro 429.'
  );

  // Tarefa aguardando o harness: o sandbox testa e o servidor decide.
  const validatingTask = state.tasks.find((t) => t.status === 'validating');
  // O veto de 0 frames só vale quando a tarefa pede um jogo rodando
  // (loop): um esqueleto não tem loop por desenho (ver LOOP_CRITERIA_RE).
  const harnessExpectLoop = validatingTask
    ? LOOP_CRITERIA_RE.test(validatingTask.acceptanceCriteria.join(' '))
    : true;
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

  // --- Assets do projeto (aba Arquivos; URLs assinadas de 1h) ---
  const [assets, setAssets] = useState<AssetItem[]>([]);
  const [downloading, setDownloading] = useState(false);

  async function fetchAssets(): Promise<AssetItem[]> {
    if (!projectId) return [];
    try {
      const res = await fetch(`/api/assets?projectId=${projectId}`);
      if (!res.ok) return [];
      const data = await res.json();
      const list = (data.assets ?? []) as AssetItem[];
      setAssets(list);
      return list;
    } catch {
      return [];
    }
  }

  useEffect(() => {
    void fetchAssets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // Mapa caminho lógico → URL assinada, para o Preview resolver `assets/...`
  // e para o zip baixar os bytes.
  const assetUrls = useMemo(
    () =>
      Object.fromEntries(
        assets.filter((a) => a.url).map((a) => [a.path, a.url as string])
      ),
    [assets]
  );

  async function handleDownloadZip() {
    if (downloading) return;
    setDownloading(true);
    try {
      const list = await fetchAssets(); // URLs novas (as antigas expiram em 1h)
      const { blob, failedAssets } = await buildGameZip({
        gameName: state.name,
        files: state.files,
        assets: list
          .filter((a) => a.url)
          .map((a) => ({ path: a.path, url: a.url as string })),
      });
      const safeName =
        state.name
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '') || 'jogo';
      triggerBlobDownload(blob, `${safeName}.zip`);
      setBanner(
        failedAssets.length > 0
          ? `Jogo baixado, mas ${failedAssets.length} asset(s) não entraram no zip (${failedAssets.join(', ')}).`
          : 'Jogo baixado! Abra o index.html dentro do zip para jogar.'
      );
    } catch {
      setBanner('Não consegui montar o zip. Tente de novo.');
    } finally {
      setDownloading(false);
    }
  }

  async function reloadFromServer(): Promise<StudioProjectState | null> {
    if (!projectId) return null;
    const res = await fetch(`/api/projects/${projectId}`);
    if (res.ok) {
      const data = await res.json();
      if (data.state) {
        setState(data.state);
        return data.state as StudioProjectState;
      }
    }
    return null;
  }

  // --- Continuação automática (só em projeto salvo + modo live) ---
  // O laço é client-side: turno → harness aprova → próximo turno sozinho,
  // até 8 turnos por sessão (o contador zera ao recarregar a página). O
  // laço começa de três jeitos: (1) início automático após um plano ou
  // uma aprovação no Pedidos (handleStartBuild), (2) botão "Começar a
  // construir" na aba Pedidos, (3) o botão manual "Executar Próximo
  // Turno" seguido de uma aprovação do harness. Não há início automático
  // ao carregar a página: abrir o jogo para olhar não dispara trabalho.
  // A preferência vive em localStorage por jogo (`auto-continue:<projectId>`);
  // sem escolha registrada, o padrão é LIGADO quando o jogo já tem ao
  // menos uma tarefa concluída (o primeiro turno já teve sucesso).
  const AUTO_CONTINUE_MAX = 8;
  const AUTO_CONTINUE_DELAY_MS = 1500;
  const AUTO_PAUSE_MESSAGE =
    'Pausa automática após 8 turnos — toque em Executar Próximo Turno para continuar.';
  const autoTurnCountRef = useRef(0);
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoPausePostedRef = useRef(false);
  const mountedRef = useRef(true);
  const loadingRef = useRef(false);
  loadingRef.current = loading;
  const stateRef = useRef(state);
  stateRef.current = state;
  const validatingTaskRef = useRef(validatingTask ?? null);
  validatingTaskRef.current = validatingTask ?? null;

  const [autoContinueOverride, setAutoContinueOverride] = useState<boolean | null>(() => {
    if (!projectId) return null;
    try {
      const v = window.localStorage.getItem(`auto-continue:${projectId}`);
      return v === 'on' ? true : v === 'off' ? false : null;
    } catch {
      return null;
    }
  });
  const autoContinueAvailable = !!projectId && runtimeMode === 'live';
  const hasCompletedTask = state.tasks.some((t) => t.status === 'completed');
  // A escolha dela (interruptor) sempre vence o padrão.
  const autoContinueOn = autoContinueOverride ?? hasCompletedTask;

  function readStoredAutoContinue(): boolean | null {
    if (!projectId) return null;
    try {
      const v = window.localStorage.getItem(`auto-continue:${projectId}`);
      return v === 'on' ? true : v === 'off' ? false : null;
    } catch {
      return null;
    }
  }

  /** Preferência efetiva para um estado dado — lê o storage, sem stale closure. */
  function isAutoContinueOn(s: StudioProjectState): boolean {
    const stored = readStoredAutoContinue();
    if (stored !== null) return stored;
    return s.tasks.some((t) => t.status === 'completed');
  }

  function stopAutoLoop() {
    if (autoTimerRef.current) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    setWorkingNote(null);
  }

  /** A mensagem de pausa dos 8 turnos vai para a Equipe uma única vez por sessão. */
  async function postAutoPauseOnce() {
    if (!projectId || autoPausePostedRef.current) return;
    autoPausePostedRef.current = true;
    try {
      await fetch('/api/equipe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId, content: AUTO_PAUSE_MESSAGE }),
      });
      setChatRefresh((k) => k + 1);
    } catch {
      /* o banner já explica a pausa; a mensagem na Equipe é um extra */
    }
  }

  /** Agenda o próximo turno automático, re-checando tudo na hora do disparo. */
  function scheduleAutoTurn() {
    if (autoTimerRef.current) clearTimeout(autoTimerRef.current);
    autoTimerRef.current = setTimeout(() => {
      autoTimerRef.current = null;
      if (!mountedRef.current) return;
      if (!projectId || runtimeMode !== 'live') return;
      if (!isAutoContinueOn(stateRef.current)) return;
      if (loadingRef.current) return;
      if (stateRef.current.tasks.some((t) => t.status === 'validating')) return;
      void triggerTurn('run_next_turn', { auto: true });
    }, AUTO_CONTINUE_DELAY_MS);
  }

  function handleAutoContinueToggle() {
    if (!projectId) return;
    const next = !autoContinueOn;
    setAutoContinueOverride(next);
    try {
      window.localStorage.setItem(`auto-continue:${projectId}`, next ? 'on' : 'off');
    } catch {
      /* a preferência é um extra; o laço segue o estado em memória */
    }
    if (!next) stopAutoLoop();
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (autoTimerRef.current) clearTimeout(autoTimerRef.current);
    };
  }, []);

  async function triggerTurn(
    action: 'run_next_turn' | 'simulate_429' | 'simulate_85_handoff',
    opts?: { auto?: boolean }
  ) {
    // Guarda contra disparo duplo (início automático + toque manual ao
    // mesmo tempo): o ref é síncrono, o estado `loading` não é.
    if (loadingRef.current) return;
    loadingRef.current = true;
    const isAuto = opts?.auto === true;
    // O teto de 8 conta turnos automáticos DISPARADOS (manual não conta).
    const turnNumber = isAuto ? autoTurnCountRef.current + 1 : 0;
    if (isAuto) {
      autoTurnCountRef.current = turnNumber;
      setWorkingNote(`Continuando automaticamente… turno ${turnNumber} de ${AUTO_CONTINUE_MAX}`);
    } else {
      setWorkingNote('Executando turno…');
    }
    setLoading(true);
    try {
      // Só o turno live vai para a Edge Function (é o único que chama
      // modelo): demo e simulações continuam na rota da Vercel.
      const useEdge =
        isEdgeBackend() && runtimeMode === 'live' && action === 'run_next_turn' && !!projectId;
      const body = projectId
        ? { projectId, action, ...(isAuto ? { auto: true } : {}) }
        : { state, action };
      const res = useEdge
        ? await postAi('/api/turn', 'turno', body)
        : await fetch('/api/turn', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          });
      const data = await res.json();
      if (!res.ok) {
        if (isAuto) {
          stopAutoLoop();
          setBanner(
            `A continuação automática parou: ${data.error ?? 'Falha na operação'}. Toque em Executar Próximo Turno para tentar de novo.`
          );
        } else {
          setBanner(`Erro: ${data.error ?? 'Falha na operação'}`);
        }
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
      // Confirma o estado salvo no servidor antes do teste: a resposta do
      // turno pode se perder (ou chegar desatualizada) e, sem o estado
      // certo, o sandbox fica sem pendingHarness e descarta os relatórios
      // do harness em silêncio — a tarefa trava em "validating" para
      // sempre (visto em 10/12/2026 na tarefa 10 do Snake teste). O reload
      // é barato e o servidor é a fonte da verdade; se ele falhar, segue
      // o estado da resposta do turno.
      let effectiveState = data.state as StudioProjectState | undefined;
      if (projectId) {
        const fresh = await reloadFromServer();
        if (fresh) effectiveState = fresh;
      }
      // Turno live aprovado pelo agente: o harness testa no Preview.
      const hasValidating =
        effectiveState &&
        (effectiveState.tasks as { status?: string }[]).some((t) => t.status === 'validating');
      if (hasValidating) {
        setActiveTab('preview');
        if (isAuto) {
          setWorkingNote(
            `Continuando automaticamente… aguardando o teste (turno ${turnNumber} de ${AUTO_CONTINUE_MAX})`
          );
        }
        return;
      }
      // Turno automático sem tarefa validando: fim das tarefas, nenhuma
      // elegível ou tarefa bloqueada — o laço para e o banner (data.message)
      // já explica o motivo.
      if (isAuto) {
        stopAutoLoop();
      }
    } finally {
      loadingRef.current = false;
      setLoading(false);
      if (!isAuto) setWorkingNote(null);
    }
  }

  /**
   * "Manda começar": dispara o primeiro turno com as tarefas pendentes e
   * liga a continuação automática para o laço encadear o resto. É o
   * início automático (após um plano ou uma aprovação) e o botão
   * "Começar a construir" — os dois usam este caminho. Recarrega o
   * estado do servidor antes de decidir, para não usar uma lista de
   * tarefas velha (o plano acabou de criar tarefas novas).
   */
  async function handleStartBuild() {
    if (!projectId || runtimeMode !== 'live') return;
    if (loadingRef.current) return;
    const fresh = (await reloadFromServer()) ?? stateRef.current;
    if (fresh.tasks.some((t) => t.status === 'validating')) return;
    const hasPending = fresh.tasks.some(
      (t) => t.status === 'pending' || t.status === 'assigned'
    );
    if (!hasPending) {
      setBanner('Não há tarefas pendentes para construir.');
      return;
    }
    // Liga a continuação automática: o botão/início é um pedido explícito
    // de construir até terminar — a usuária pode desligar para parar.
    setAutoContinueOverride(true);
    try {
      window.localStorage.setItem(`auto-continue:${projectId}`, 'on');
    } catch {
      /* a preferência é um extra; o laço segue o estado em memória */
    }
    await triggerTurn('run_next_turn');
  }

  async function handleHarnessDone() {
    // A tarefa que estava `validating` ANTES do reload: é ela que o
    // harness acabou de decidir.
    const validatedTaskId = validatingTaskRef.current?.id ?? null;
    const newState = await reloadFromServer();
    setChatRefresh((k) => k + 1);
    if (!projectId || runtimeMode !== 'live' || !newState || !validatedTaskId) return;
    const task = newState.tasks.find((t) => t.id === validatedTaskId);
    if (!task || task.status !== 'completed') {
      // Teste reprovou (a tarefa voltou para assigned/pending) ou travou
      // (blocked_user após 3 tentativas): o laço para; os detalhes da falha
      // já estão na Equipe, gravados pelo servidor.
      stopAutoLoop();
      setBanner(
        task?.status === 'blocked_user'
          ? 'A tarefa travou após 3 tentativas — continuação automática pausada.'
          : 'O teste reprovou o jogo — continuação automática pausada. Veja a Equipe.'
      );
      return;
    }
    // Tarefa aprovada: o laço continua se o controle estiver ligado.
    if (!isAutoContinueOn(newState)) {
      stopAutoLoop();
      return;
    }
    if (autoTurnCountRef.current >= AUTO_CONTINUE_MAX) {
      stopAutoLoop();
      await postAutoPauseOnce();
      setBanner(AUTO_PAUSE_MESSAGE);
      return;
    }
    scheduleAutoTurn();
  }

  // Um plano foi criado: recarrega tarefas e agentes da página para a
  // usuária ver o resultado sem precisar recarregar na mão.
  async function handlePlanDone() {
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
              title="Quem está trabalhando neste jogo agora"
            >
              <span
                className={`h-2 w-2 rounded-full ${workingNote || activeAgent ? 'animate-pulse bg-success' : 'bg-muted'}`}
              />
              <span className="text-muted">
                {workingNote ?? (activeAgent ? activeAgent.displayName : 'Ninguém trabalhando agora')}
              </span>
            </div>
            <div
              className="flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs"
              title="Custo total das APIs neste projeto, em dólares. APIs gratuitas não somam nada."
            >
              <DollarSign className="h-3.5 w-3.5 text-success" />
              <span className="font-mono font-semibold text-success">
                ${state.totalCostUsd.toFixed(4)}
              </span>
              <span className="text-muted">do projeto</span>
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

            {autoContinueAvailable && (
              <label
                className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 text-xs font-semibold text-ink hover:bg-elevated"
                title="Quando ligado, após cada teste aprovado o próximo turno começa sozinho (máx. 8 por sessão)."
              >
                <input
                  type="checkbox"
                  checked={autoContinueOn}
                  onChange={handleAutoContinueToggle}
                  className="h-4 w-4 accent-cyan-400"
                />
                Continuar sozinho
                <span className="font-normal text-muted">
                  Mantenha esta página aberta: o teste do jogo roda no seu navegador.
                </span>
              </label>
            )}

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

        {/* Baixar o jogo: zip com todos os arquivos + assets, pronto para jogar offline */}
        <section className="flex flex-wrap items-center gap-2">
          <button
            disabled={downloading}
            onClick={() => void handleDownloadZip()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-surface px-3 py-2.5 text-xs font-semibold text-ink hover:bg-elevated disabled:opacity-40"
            title="Baixa um .zip com index.html, src/main.js e os assets — funciona offline."
          >
            <Download className="h-4 w-4 text-muted" />
            {downloading ? 'Montando o zip…' : 'Baixar jogo (.zip)'}
          </button>
          <span className="text-[11px] text-muted">
            O zip inclui os assets enviados e um README explicando como jogar.
          </span>
        </section>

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
            expectLoop={harnessExpectLoop}
            assetUrls={assetUrls}
            onHarnessDone={handleHarnessDone}
          />
        )}

        {activeTab === 'pedidos' && (
          <section className="rounded-2xl border border-line bg-surface/80 p-4">
            {projectId ? (
              <PedidosChat
                projectId={projectId}
                refreshKey={chatRefresh}
                onPlanDone={() => void handlePlanDone()}
                onWorkingChange={setWorkingNote}
                hasPendingTasks={state.tasks.some(
                  (t) => t.status === 'pending' || t.status === 'assigned'
                )}
                turnRunning={loading || !!validatingTask}
                onStartBuild={() => void handleStartBuild()}
              />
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
            {projectId && (
              <AssetsPanel
                projectId={projectId}
                assets={assets}
                onChanged={() => void fetchAssets()}
              />
            )}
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
