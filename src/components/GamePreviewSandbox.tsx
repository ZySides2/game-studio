'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ProjectFile } from '@/lib/types';
import { buildSandboxedPreviewHtml } from '@/lib/harness/bundler';
import { CheckCircle2, AlertTriangle, RefreshCw, ShieldCheck, Maximize, Minimize } from 'lucide-react';

interface HarnessReport {
  executed: boolean;
  passed: boolean;
  failure_source: 'none' | 'game_runtime' | 'game_assertion' | 'harness_error';
  fps_measured: number | null;
  logs: string[];
  input_responsive?: boolean | null;
  input_detail?: string;
  cover_data_url?: string | null;
}

interface PendingHarness {
  checkpointId: string;
  taskId: string;
  operationId: string;
}

interface Props {
  files: ProjectFile[];
  epoch: number;
  /** Quando há turno aguardando validação, o relatório vai para /api/harness. */
  projectId?: string;
  pendingHarness?: PendingHarness | null;
  /** A tarefa em validação pede um jogo rodando (loop)? Padrão true. */
  expectLoop?: boolean;
  /** Mapa caminho lógico do asset → URL assinada (ex.: {'assets/sprite.png': 'https://...'}). */
  assetUrls?: Record<string, string>;
  /** Chamado quando o servidor decide o turno (para recarregar o projeto). */
  onHarnessDone?: () => void;
}

export function GamePreviewSandbox({ files, epoch, projectId, pendingHarness, expectLoop, assetUrls, onHarnessDone }: Props) {
  const [runCounter, setRunCounter] = useState(0);
  const [report, setReport] = useState<HarnessReport | null>(null);
  const [sending, setSending] = useState(false);
  // Tela cheia: 'native' usa a Fullscreen API; 'css' é o fallback (overlay
  // fixed) para navegadores sem a API — o Safari do iPhone não deixa um
  // elemento qualquer entrar em tela cheia (só vídeo), então sem o fallback
  // o botão não faria nada no celular dela.
  const containerRef = useRef<HTMLDivElement>(null);
  const [fullscreenMode, setFullscreenMode] = useState<'native' | 'css' | null>(null);
  const isFullscreen = fullscreenMode !== null;

  async function toggleFullscreen() {
    const el = containerRef.current;
    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        /* o listener de fullscreenchange sincroniza o estado */
      }
      return;
    }
    if (fullscreenMode === 'css') {
      setFullscreenMode(null);
      return;
    }
    if (!el) return;
    const req =
      (el as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void })
        .requestFullscreen ??
      (el as HTMLElement & { webkitRequestFullscreen?: () => Promise<void> | void })
        .webkitRequestFullscreen;
    if (typeof req === 'function') {
      try {
        await req.call(el);
        return; // o evento fullscreenchange confirma e liga o modo native
      } catch {
        /* recusado ou sem suporte: cai para o fallback CSS abaixo */
      }
    }
    setFullscreenMode('css');
  }

  useEffect(() => {
    function onFullscreenChange() {
      if (document.fullscreenElement) setFullscreenMode('native');
      else setFullscreenMode((m) => (m === 'native' ? null : m));
    }
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', onFullscreenChange);
    };
  }, []);

  // No fallback CSS o ESC do navegador não sai sozinho: fecha com a tecla.
  useEffect(() => {
    if (fullscreenMode !== 'css') return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setFullscreenMode(null);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreenMode]);

  const nonce = useMemo(() => `nonce_${epoch}_${runCounter}`, [epoch, runCounter]);
  const srcDoc = useMemo(
    () => buildSandboxedPreviewHtml(files, nonce, { expectLoop: expectLoop ?? true, assetUrls }),
    [files, nonce, expectLoop, assetUrls]
  );
  const currentNonceRef = useRef(nonce);
  currentNonceRef.current = nonce;
  const pendingRef = useRef(pendingHarness);
  pendingRef.current = pendingHarness;
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const onDoneRef = useRef(onHarnessDone);
  onDoneRef.current = onHarnessDone;
  const sentForNonceRef = useRef<string | null>(null);
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setReport(null);
    retryCountRef.current = 0;
  }, [nonce]);

  useEffect(() => {
    async function sendToServer(payload: HarnessReport) {
      const pending = pendingRef.current;
      const pid = projectIdRef.current;
      if (!pending || !pid) {
        // O relatório chegou mas não há turno aguardando validação neste
        // estado da página (ex.: a resposta do turno se perdeu e o
        // pendingHarness está nulo). Descartar em silêncio travava a tarefa
        // em "validating" para sempre (visto em 10/12/2026 na tarefa 10 do
        // Snake teste) — registra para diagnosticar; o reload após o turno
        // (StudioDashboard) repõe o pendingHarness e o próximo teste decide.
        console.warn(
          '[harness] relatório pronto mas sem turno aguardando validação — o estado da página pode estar desatualizado.'
        );
        return;
      }
      if (sentForNonceRef.current === currentNonceRef.current) return;
      sentForNonceRef.current = currentNonceRef.current;
      setSending(true);
      try {
        const res = await fetch('/api/harness', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            projectId: pid,
            checkpointId: pending.checkpointId,
            operationId: pending.operationId,
            nonce: currentNonceRef.current,
            passed: payload.passed,
            failureSource: payload.failure_source,
            fps: payload.fps_measured,
            logs: payload.logs,
            inputResponsive: payload.input_responsive ?? null,
            inputDetail: payload.input_detail ?? null,
            coverDataUrl: payload.cover_data_url ?? null,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.retry && retryCountRef.current < 2) {
          retryCountRef.current += 1;
          sentForNonceRef.current = null;
          setRunCounter((c) => c + 1);
          return;
        }
        onDoneRef.current?.();
      } catch {
        // Falha de rede ao enviar: antes, o relatório morria aqui e o nonce
        // já marcado como enviado travava a tarefa (nunca haveria outro
        // relatório para o mesmo nonce). Tenta de novo com um novo nonce
        // (remonta o sandbox), no máximo 2 vezes.
        if (retryCountRef.current < 2) {
          retryCountRef.current += 1;
          sentForNonceRef.current = null;
          if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
          retryTimerRef.current = setTimeout(() => setRunCounter((c) => c + 1), 1500);
        } else {
          console.warn(
            '[harness] não consegui enviar o relatório do teste ao servidor. Toque em "Reiniciar & Testar" ou recarregue a página.'
          );
        }
      } finally {
        setSending(false);
      }
    }

    function handleMessage(event: MessageEvent) {
      const data = event.data;
      if (!data || data.type !== 'HARNESS_REPORT') return;
      // Valida o nonce da execução ativa para rejeitar relatórios antigos
      if (data.nonce !== currentNonceRef.current) return;
      const payload = data.payload as HarnessReport;
      setReport(payload);
      void sendToServer(payload);
    }

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className={`flex flex-col gap-3 rounded-xl border border-line bg-surface/80 p-3 ${
        fullscreenMode === 'css' ? 'fixed inset-0 z-50 overflow-auto rounded-none border-0' : ''
      } ${isFullscreen ? 'h-full' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-ink">
          <ShieldCheck className="h-4 w-4 text-success" />
          <span className="font-semibold">Sandbox Isolado</span>
          <span className="rounded bg-elevated px-2 py-0.5 font-mono text-[11px] text-muted">
            {nonce}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => void toggleFullscreen()}
            title={isFullscreen ? 'Sair da tela cheia' : 'Ver o jogo em tela cheia'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-elevated px-3 py-1.5 text-xs font-medium text-ink hover:bg-elevated active:scale-95"
          >
            {isFullscreen ? (
              <>
                <Minimize className="h-3.5 w-3.5" />
                Sair da tela cheia
              </>
            ) : (
              <>
                <Maximize className="h-3.5 w-3.5" />
                Tela cheia
              </>
            )}
          </button>

          {!isFullscreen && (
            <button
              onClick={() => setRunCounter((c) => c + 1)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-elevated px-3 py-1.5 text-xs font-medium text-ink hover:bg-elevated active:scale-95"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reiniciar & Testar
            </button>
          )}
        </div>
      </div>

      {/* Iframe sem allow-same-origin: origem opaca + comunicação estrita via postMessage */}
      <div
        className={`relative overflow-hidden rounded-lg border border-line bg-base ${
          isFullscreen ? 'min-h-0 w-full flex-1' : 'aspect-[16/10] w-full'
        }`}
      >
        <iframe
          key={nonce}
          title="HTML Game Sandbox Preview"
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          className="h-full w-full border-0"
        />
      </div>

      {/* Telemetria do test-harness.js (escondida em tela cheia: o jogo ocupa a tela) */}
      {!isFullscreen && (
        <div className="rounded-lg border border-line bg-base p-2.5 text-xs">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-semibold text-ink">Telemetria test-harness.js</span>
            {!report ? (
              <span className="text-warn">Executando inspeção (1.4s)...</span>
            ) : report.passed ? (
              <span className="inline-flex items-center gap-1 font-medium text-success">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Aprovado ({report.fps_measured ?? 60} FPS)
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 font-medium text-danger">
                <AlertTriangle className="h-3.5 w-3.5" />
                Veto ({report.failure_source})
              </span>
            )}
          </div>
          <div className="space-y-1 font-mono text-[11px] text-muted">
            {(report?.logs ?? ['Aguardando relatório via postMessage...']).map((line, i) => (
              <div key={i}>{line}</div>
            ))}
            {sending && <div>Enviando o resultado do teste para o servidor…</div>}
            {pendingHarness && !report && (
              <div>O resultado deste teste decide o turno automaticamente.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
