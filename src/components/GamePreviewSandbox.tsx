'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ProjectFile } from '@/lib/types';
import { buildSandboxedPreviewHtml } from '@/lib/harness/bundler';
import { CheckCircle2, AlertTriangle, RefreshCw, ShieldCheck } from 'lucide-react';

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
  /** Chamado quando o servidor decide o turno (para recarregar o projeto). */
  onHarnessDone?: () => void;
}

export function GamePreviewSandbox({ files, epoch, projectId, pendingHarness, expectLoop, onHarnessDone }: Props) {
  const [runCounter, setRunCounter] = useState(0);
  const [report, setReport] = useState<HarnessReport | null>(null);
  const [sending, setSending] = useState(false);

  const nonce = useMemo(() => `nonce_${epoch}_${runCounter}`, [epoch, runCounter]);
  const srcDoc = useMemo(
    () => buildSandboxedPreviewHtml(files, nonce, { expectLoop: expectLoop ?? true }),
    [files, nonce, expectLoop]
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

  useEffect(() => {
    setReport(null);
    retryCountRef.current = 0;
  }, [nonce]);

  useEffect(() => {
    async function sendToServer(payload: HarnessReport) {
      const pending = pendingRef.current;
      const pid = projectIdRef.current;
      if (!pending || !pid) return;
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
        /* sem conexão com o servidor: a telemetria continua visível */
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
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-line bg-surface/80 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-ink">
          <ShieldCheck className="h-4 w-4 text-success" />
          <span className="font-semibold">Sandbox Isolado</span>
          <span className="rounded bg-elevated px-2 py-0.5 font-mono text-[11px] text-muted">
            {nonce}
          </span>
        </div>

        <button
          onClick={() => setRunCounter((c) => c + 1)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-elevated px-3 py-1.5 text-xs font-medium text-ink hover:bg-elevated active:scale-95"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Reiniciar & Testar
        </button>
      </div>

      {/* Iframe sem allow-same-origin: origem opaca + comunicação estrita via postMessage */}
      <div className="relative aspect-[16/10] w-full overflow-hidden rounded-lg border border-line bg-base">
        <iframe
          key={nonce}
          title="HTML Game Sandbox Preview"
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          className="h-full w-full border-0"
        />
      </div>

      {/* Telemetria do test-harness.js */}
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
    </div>
  );
}
