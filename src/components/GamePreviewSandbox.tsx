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
}

interface Props {
  files: ProjectFile[];
  epoch: number;
}

export function GamePreviewSandbox({ files, epoch }: Props) {
  const [runCounter, setRunCounter] = useState(0);
  const [report, setReport] = useState<HarnessReport | null>(null);

  const nonce = useMemo(() => `nonce_${epoch}_${runCounter}`, [epoch, runCounter]);
  const srcDoc = useMemo(() => buildSandboxedPreviewHtml(files, nonce), [files, nonce]);
  const currentNonceRef = useRef(nonce);
  currentNonceRef.current = nonce;

  useEffect(() => {
    setReport(null);
  }, [nonce]);

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      const data = event.data;
      if (!data || data.type !== 'HARNESS_REPORT') return;
      // Valida o nonce da execução ativa para rejeitar relatórios antigos
      if (data.nonce !== currentNonceRef.current) return;
      setReport(data.payload as HarnessReport);
    }

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-slate-800 bg-slate-900/80 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-slate-300">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          <span className="font-semibold">Sandbox Isolado</span>
          <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-400">
            {nonce}
          </span>
        </div>

        <button
          onClick={() => setRunCounter((c) => c + 1)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 active:scale-95"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Reiniciar & Testar
        </button>
      </div>

      {/* Iframe sem allow-same-origin: origem opaca + comunicação estrita via postMessage */}
      <div className="relative aspect-[16/10] w-full overflow-hidden rounded-lg border border-slate-700 bg-slate-950">
        <iframe
          key={nonce}
          title="HTML Game Sandbox Preview"
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          className="h-full w-full border-0"
        />
      </div>

      {/* Telemetria do test-harness.js */}
      <div className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-xs">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="font-semibold text-slate-300">Telemetria test-harness.js</span>
          {!report ? (
            <span className="text-amber-400">Executando inspeção (1.4s)...</span>
          ) : report.passed ? (
            <span className="inline-flex items-center gap-1 font-medium text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Aprovado ({report.fps_measured ?? 60} FPS)
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 font-medium text-rose-400">
              <AlertTriangle className="h-3.5 w-3.5" />
              Veto ({report.failure_source})
            </span>
          )}
        </div>
        <div className="space-y-1 font-mono text-[11px] text-slate-400">
          {(report?.logs ?? ['Aguardando relatório via postMessage...']).map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      </div>
    </div>
  );
}
