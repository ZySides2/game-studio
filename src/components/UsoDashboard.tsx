'use client';

import { useState } from 'react';
import Link from 'next/link';
import { BarChart3, KeyRound, MessagesSquare, Trophy } from 'lucide-react';
import { agentColor } from '@/lib/agents/colors';
import type { UsageAgentStat, UsageStats } from '@/lib/usage/stats';

export type { UsageAgentStat, UsageStats };

const RANGES = [
  { key: 'today', label: 'Hoje' },
  { key: '7d', label: '7 dias' },
  { key: '30d', label: '30 dias' },
  { key: 'all', label: 'Tudo' },
] as const;

function formatTokens(n: number): string {
  return n.toLocaleString('pt-BR');
}

function formatCost(cost: number | null | undefined): string {
  if (cost === null || cost === undefined) return '—';
  return `US$ ${cost.toFixed(4).replace('.', ',')}`;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

function statusChip(a: UsageAgentStat): { label: string; cls: string } {
  if (a.removed) return { label: 'Removido', cls: 'border-line bg-surface text-muted' };
  switch (a.status) {
    case 'available':
      return { label: 'Disponível', cls: 'border-success/40 bg-success/10 text-success' };
    case 'warning':
      return { label: 'Aviso: 85% do limite', cls: 'border-warn/40 bg-warn/10 text-warn' };
    case 'exhausted':
      return { label: 'Limite esgotado', cls: 'border-danger/40 bg-danger/10 text-danger' };
    case 'cooldown':
      return { label: 'Em cooldown', cls: 'border-warn/40 bg-warn/10 text-warn' };
    case 'paused':
      return { label: 'Pausado', cls: 'border-line bg-surface text-muted' };
  }
}

function colorFor(providerKind: string, displayName: string): string {
  return providerKind === 'openai_compatible'
    ? agentColor('openai', displayName)
    : agentColor(providerKind, displayName);
}

export function UsoDashboard({ initialData }: { initialData: UsageStats }) {
  const [data, setData] = useState<UsageStats>(initialData);
  const [range, setRange] = useState<string>(initialData.range);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<'tokens' | 'cost'>('tokens');
  const [error, setError] = useState<string | null>(null);

  async function changeRange(next: string) {
    if (next === range) return;
    setRange(next);
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/usage?range=${next}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? 'Erro ao carregar o uso.');
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar o uso.');
    } finally {
      setLoading(false);
    }
  }

  const hasCost = data.totals.costUsd !== null;
  const costTotal = data.agents.reduce((s, a) => s + (a.costUsd ?? 0), 0);
  const maxDaily = Math.max(1, ...data.daily.map((d) => d.tokens));
  const ranked = data.agents.filter((a) => a.tokens > 0 || a.calls > 0);

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-5 px-4 pb-28 pt-6">
      <header>
        <h1 className="font-display text-2xl font-bold tracking-wide">Uso</h1>
        <p className="mt-1 text-sm text-muted">Quanto cada IA já trabalhou neste estúdio.</p>
      </header>

      {/* Seletor de período */}
      <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Período">
        {RANGES.map((r) => (
          <button
            key={r.key}
            type="button"
            onClick={() => void changeRange(r.key)}
            className={`min-h-[40px] shrink-0 rounded-full border px-3 py-2 text-xs font-bold ${
              range === r.key
                ? 'border-neon-cyan bg-neon-cyan/15 text-neon-cyan'
                : 'border-line bg-surface text-muted'
            }`}
          >
            {r.label}
          </button>
        ))}
      </div>

      {loading && <p className="text-sm text-muted">Carregando…</p>}
      {error && (
        <p className="rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
          {error}
        </p>
      )}

      {data.totals.calls === 0 ? (
        <section className="rounded-2xl border border-line bg-surface/80 p-5 text-center">
          <BarChart3 className="mx-auto h-8 w-8 text-neon-cyan" />
          <p className="mt-3 font-semibold">Nenhum uso registrado ainda</p>
          <p className="mt-1 text-sm text-muted">
            Os números aparecem depois que as IAs responderem no Papo ou passarem no teste da
            aba APIs.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link
              href="/papo"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl bg-gradient-to-r from-neon-cyan to-neon-violet px-4 py-2 text-sm font-bold text-base"
            >
              <MessagesSquare className="h-4 w-4" />
              Conversar no Papo
            </Link>
            <Link
              href="/apis"
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-line bg-elevated px-4 py-2 text-sm font-semibold"
            >
              <KeyRound className="h-4 w-4" />
              Ver APIs
            </Link>
          </div>
        </section>
      ) : (
        <>
          {/* Trabalhando agora */}
          {data.workingNow && (
            <section className="flex items-center gap-3 rounded-2xl border border-success/40 bg-success/10 p-4">
              <span className="relative flex h-3 w-3 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-75" />
                <span className="relative inline-flex h-3 w-3 rounded-full bg-success" />
              </span>
              <p className="text-sm">
                <span className="font-bold">Trabalhando agora: </span>
                {data.workingNow.name}
              </p>
            </section>
          )}

          {/* Totais */}
          <section className="grid grid-cols-3 gap-2">
            <div className="rounded-2xl border border-line bg-surface p-3 text-center">
              <p className="font-mono text-lg font-bold">{formatTokens(data.totals.tokens)}</p>
              <p className="text-xs text-muted">tokens</p>
            </div>
            <div className="rounded-2xl border border-line bg-surface p-3 text-center">
              <p className="font-mono text-lg font-bold">{formatTokens(data.totals.calls)}</p>
              <p className="text-xs text-muted">chamadas</p>
            </div>
            <div className="rounded-2xl border border-line bg-surface p-3 text-center">
              <p className="font-mono text-lg font-bold">{formatCost(data.totals.costUsd)}</p>
              <p className="text-xs text-muted">custo</p>
            </div>
          </section>

          {/* % por IA */}
          <section className="rounded-2xl border border-line bg-surface p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-bold">Uso por IA</h2>
              {hasCost && (
                <div className="flex gap-1" role="group" aria-label="Medida">
                  {(['tokens', 'cost'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMode(m)}
                      className={`min-h-[32px] rounded-full border px-2.5 py-1 text-xs font-bold ${
                        mode === m
                          ? 'border-neon-cyan bg-neon-cyan/15 text-neon-cyan'
                          : 'border-line bg-base text-muted'
                      }`}
                    >
                      {m === 'tokens' ? 'Tokens' : 'Custo'}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="mt-3 flex flex-col gap-3">
              {ranked.map((a) => {
                const value = mode === 'tokens' ? a.tokens : (a.costUsd ?? 0);
                const pct =
                  mode === 'tokens'
                    ? a.pct
                    : costTotal > 0
                      ? Number((((a.costUsd ?? 0) / costTotal) * 100).toFixed(1))
                      : 0;
                return (
                  <div key={a.id ?? a.name}>
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className="inline-block h-3 w-3 shrink-0 rounded-full"
                          style={{ backgroundColor: colorFor(a.providerKind, a.name) }}
                        />
                        <span className="truncate font-semibold">{a.name}</span>
                      </span>
                      <span className="shrink-0 font-mono text-xs text-muted">
                        {mode === 'tokens' ? formatTokens(value) : formatCost(value)} · {pct}%
                      </span>
                    </div>
                    <div className="mt-1 h-2 overflow-hidden rounded-full bg-base">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${Math.min(pct, 100)}%`,
                          backgroundColor: colorFor(a.providerKind, a.name),
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Ranking */}
          <section className="rounded-2xl border border-line bg-surface p-4">
            <h2 className="flex items-center gap-2 font-display text-base font-bold">
              <Trophy className="h-4 w-4 text-warn" />
              Quem trabalhou mais
            </h2>
            <ol className="mt-3 flex flex-col gap-2">
              {ranked.map((a, i) => (
                <li key={a.id ?? a.name} className="flex items-center gap-3 text-sm">
                  <span className="w-5 shrink-0 text-center font-mono font-bold text-muted">
                    {i + 1}º
                  </span>
                  <span
                    className="inline-block h-3 w-3 shrink-0 rounded-full"
                    style={{ backgroundColor: colorFor(a.providerKind, a.name) }}
                  />
                  <span className="min-w-0 flex-1 truncate font-semibold">{a.name}</span>
                  <span className="shrink-0 font-mono text-xs text-muted">
                    {formatTokens(a.calls)} chamadas · {formatTokens(a.tokens)} tokens
                  </span>
                </li>
              ))}
            </ol>
          </section>

          {/* Orçamento diário por agente */}
          <section className="flex flex-col gap-3">
            <h2 className="font-display text-base font-bold">Orçamento diário</h2>
            {data.agents.map((a) => {
              const chip = statusChip(a);
              return (
                <article
                  key={a.id ?? a.name}
                  className="rounded-2xl border border-line bg-surface p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="inline-block h-3 w-3 shrink-0 rounded-full"
                      style={{ backgroundColor: colorFor(a.providerKind, a.name) }}
                    />
                    <h3 className="min-w-0 flex-1 truncate font-semibold">{a.name}</h3>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${chip.cls}`}
                    >
                      {chip.label}
                    </span>
                  </div>
                  {a.dailyTokenLimit > 0 && (
                    <>
                      <div className="mt-3 flex items-center justify-between text-xs text-muted">
                        <span>
                          Hoje: {formatTokens(a.usedTodayTokens)} /{' '}
                          {formatTokens(a.dailyTokenLimit)} tokens
                        </span>
                        <span className="font-mono">{a.usedTodayPct}%</span>
                      </div>
                      <div className="mt-1 h-2 overflow-hidden rounded-full bg-base">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-neon-cyan to-neon-violet transition-all"
                          style={{ width: `${Math.min(a.usedTodayPct, 100)}%` }}
                        />
                      </div>
                    </>
                  )}
                  <p className="mt-2 text-xs text-muted">
                    {a.calls} chamadas neste período
                    {a.errors429 > 0 &&
                      ` · ${a.errors429} erro${a.errors429 > 1 ? 's' : ''} de limite (429)`}
                    {a.status === 'cooldown' &&
                      a.cooldownUntil &&
                      ` · volta às ${formatTime(a.cooldownUntil)}`}
                  </p>
                </article>
              );
            })}
          </section>

          {/* Mini-gráfico diário */}
          <section className="rounded-2xl border border-line bg-surface p-4">
            <h2 className="font-display text-base font-bold">Tokens por dia (7 dias)</h2>
            <div className="mt-4 flex h-24 items-end gap-2">
              {data.daily.map((d) => (
                <div key={d.date} className="flex flex-1 flex-col items-center gap-1">
                  <div
                    className="w-full rounded-t-md bg-gradient-to-t from-neon-cyan to-neon-violet"
                    style={{ height: `${Math.max((d.tokens / maxDaily) * 100, d.tokens > 0 ? 4 : 1)}%` }}
                    title={`${d.label}: ${formatTokens(d.tokens)} tokens`}
                  />
                  <span className="text-[10px] text-muted">{d.label}</span>
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </main>
  );
}
