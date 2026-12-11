'use client';

import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Power,
  Trash2,
  X,
} from 'lucide-react';
import { API_PRESETS, providerLabel } from '@/lib/agents/presets';
import { agentColor, agentInitial } from '@/lib/agents/colors';
import type { AgentWithUsage } from '@/lib/agents/store';
import type { ProviderLimit } from '@/lib/types';
import type { ProviderKind } from '@/lib/providers/adapters';
import { postAi } from '@/lib/ai-backend';

interface FormState {
  presetKey: string;
  displayName: string;
  providerKind: ProviderKind;
  baseUrl: string;
  modelName: string;
  apiKey: string;
  capabilities: string[];
  dailyTokenLimit: string;
  priceInPer1m: string;
  priceOutPer1m: string;
  priority: string;
}

const EMPTY_FORM: FormState = {
  presetKey: 'google',
  displayName: '',
  providerKind: 'google',
  baseUrl: '',
  modelName: 'gemini-3.7-flash',
  apiKey: '',
  capabilities: ['code', 'planning', 'chat'],
  dailyTokenLimit: '200000',
  priceInPer1m: '',
  priceOutPer1m: '',
  priority: '100',
};

interface TestResult {
  ok: boolean;
  text?: string;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number | null;
  error?: string;
  errorDetail?: string;
}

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

function statusChip(status: AgentWithUsage['status']): { label: string; cls: string } {
  switch (status) {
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

const CAPABILITY_LABELS: { key: string; label: string }[] = [
  { key: 'code', label: 'Código' },
  { key: 'planning', label: 'Planejamento' },
  { key: 'chat', label: 'Conversa' },
];

const inputCls =
  'w-full rounded-xl border border-line bg-base px-3 py-2.5 text-sm text-ink placeholder:text-muted/60 focus:border-neon-cyan focus:outline-none';
const labelCls = 'mb-1 block text-xs font-semibold uppercase tracking-wide text-muted';

type AgentWithLimit = AgentWithUsage & { limit?: ProviderLimit | null };

export function ApisManager({
  initialAgents,
  loadError,
  secretConfigured,
}: {
  initialAgents: AgentWithLimit[];
  loadError: string | null;
  secretConfigured: boolean;
}) {
  const [agents, setAgents] = useState<AgentWithLimit[]>(initialAgents);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [showKey, setShowKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmPauseAll, setConfirmPauseAll] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});

  async function refresh() {
    try {
      const res = await fetch('/api/agents');
      const data = await res.json();
      if (res.ok) setAgents(data.agents ?? []);
    } catch {
      /* mantém a lista atual */
    }
  }

  function applyPreset(presetKey: string) {
    const preset = API_PRESETS.find((p) => p.key === presetKey);
    if (!preset) return;
    setForm((f) => ({
      ...f,
      presetKey,
      providerKind: preset.providerKind,
      baseUrl: preset.baseUrl,
      modelName: preset.modelSuggestion,
    }));
  }

  function openAdd() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
    setShowForm(true);
  }

  function openEdit(agent: AgentWithUsage) {
    const preset =
      API_PRESETS.find(
        (p) => p.providerKind === agent.providerKind && p.baseUrl === (agent.baseUrl ?? '')
      ) ?? API_PRESETS.find((p) => p.key === 'custom');
    setEditingId(agent.id);
    setForm({
      presetKey: preset?.key ?? 'custom',
      displayName: agent.displayName,
      providerKind: agent.providerKind,
      baseUrl: agent.baseUrl ?? '',
      modelName: agent.modelName,
      apiKey: '',
      capabilities: agent.capabilities,
      dailyTokenLimit: String(agent.dailyTokenLimit),
      priceInPer1m:
        agent.priceInPer1m === null ? '' : String(agent.priceInPer1m),
      priceOutPer1m:
        agent.priceOutPer1m === null ? '' : String(agent.priceOutPer1m),
      priority: String(agent.priority),
    });
    setError(null);
    setShowForm(true);
  }

  async function submitForm(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const body: Record<string, unknown> = {
      displayName: form.displayName,
      providerKind: form.providerKind,
      baseUrl: form.baseUrl,
      modelName: form.modelName,
      capabilities: form.capabilities,
      dailyTokenLimit: Number(form.dailyTokenLimit),
      priceInPer1m: form.priceInPer1m === '' ? null : Number(form.priceInPer1m),
      priceOutPer1m: form.priceOutPer1m === '' ? null : Number(form.priceOutPer1m),
      priority: Number(form.priority),
    };
    if (form.apiKey) body.apiKey = form.apiKey;
    if (!editingId && !form.apiKey) {
      setError('Cole a chave da API.');
      setBusy(false);
      return;
    }
    try {
      const res = await fetch(
        editingId ? `/api/agents/${editingId}` : '/api/agents',
        {
          method: editingId ? 'PATCH' : 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }
      );
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Não foi possível salvar o agente.');
        setBusy(false);
        return;
      }
      setShowForm(false);
      setEditingId(null);
      setBusy(false);
      await refresh();
    } catch {
      setError('Falha de conexão ao salvar o agente.');
      setBusy(false);
    }
  }

  async function testAgent(id: string) {
    setTestingId(id);
    setTestResults((r) => {
      const next = { ...r };
      delete next[id];
      return next;
    });
    try {
      const res = await postAi(`/api/agents/${id}/test`, 'testar-chave', { agentId: id });
      const data = await res.json();
      setTestResults((r) => ({
        ...r,
        [id]: {
          ok: res.ok && data.ok === true,
          text: data.text,
          latencyMs: data.latencyMs,
          inputTokens: data.inputTokens,
          outputTokens: data.outputTokens,
          costUsd: data.costUsd,
          error: data.error,
          errorDetail: data.errorDetail,
        },
      }));
    } catch {
      setTestResults((r) => ({
        ...r,
        [id]: { ok: false, error: 'Falha de conexão ao testar.' },
      }));
    } finally {
      setTestingId(null);
      await refresh();
    }
  }

  async function toggleEnabled(agent: AgentWithUsage) {
    const res = await fetch(`/api/agents/${agent.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ isEnabled: !agent.isEnabled }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? 'Não foi possível mudar o agente.');
      return;
    }
    await refresh();
  }

  async function removeAgent(id: string) {
    const res = await fetch(`/api/agents/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? 'Não foi possível apagar o agente.');
      return;
    }
    setConfirmDeleteId(null);
    await refresh();
  }

  async function setAllEnabled(enabled: boolean) {
    setBusy(true);
    for (const agent of agents) {
      if (agent.isEnabled === enabled) continue;
      await fetch(`/api/agents/${agent.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ isEnabled: enabled }),
      });
    }
    setConfirmPauseAll(false);
    setBusy(false);
    await refresh();
  }

  const anyEnabled = agents.some((a) => a.isEnabled);
  const preset = API_PRESETS.find((p) => p.key === form.presetKey);

  return (
    <main className="mx-auto min-h-screen max-w-4xl px-4 pb-28 pt-6">
      <header className="mb-5">
        <h1 className="font-display text-2xl font-bold tracking-wide">
          Minhas <span className="text-neon-cyan">APIs</span>
        </h1>
        <p className="mt-1 text-sm text-muted">
          Cada API cadastrada vira um agente da equipe. Cadastre quantas quiser.
        </p>
      </header>

      {loadError && (
        <div className="mb-4 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
          Não consegui carregar os agentes: {loadError}
        </div>
      )}

      {!secretConfigured && (
        <div className="mb-4 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm text-warn">
          Falta configurar o segredo KEYS_ENCRYPTION_SECRET na Vercel. Enquanto
          isso, o cadastro e o teste de chaves ficam desativados — as chaves
          precisam dele para serem guardadas com segurança.
        </div>
      )}

      {error && (
        <div className="mb-4 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
          {error}
        </div>
      )}

      <div className="mb-5 rounded-2xl border border-line bg-surface/60 p-4 text-sm">
        <p className="mb-2 flex items-center gap-2 font-semibold text-ink">
          <AlertTriangle className="h-4 w-4 shrink-0 text-warn" />
          Antes de cadastrar, vale saber
        </p>
        <ul className="list-disc space-y-1 pl-5 text-muted">
          <li>
            Várias chaves do mesmo projeto do Google não somam limite: a cota
            do Gemini é por projeto, não por chave.
          </li>
          <li>
            Ollama ou modelo local não é alcançável a partir da Vercel: o site
            roda na nuvem, não no seu celular.
          </li>
          <li>
            Criar várias contas só para burlar limite viola os termos dos
            provedores e pode levar a banimento.
          </li>
        </ul>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={openAdd}
          disabled={!secretConfigured}
          className="flex min-h-[44px] items-center gap-2 rounded-xl bg-gradient-to-r from-neon-cyan to-neon-violet px-4 py-2 text-sm font-bold text-base shadow-glow disabled:opacity-40"
        >
          <Plus className="h-4 w-4" />
          Adicionar API
        </button>
        {agents.length > 0 && (
          <button
            type="button"
            onClick={() => {
              if (confirmPauseAll) {
                void setAllEnabled(!anyEnabled);
              } else {
                setConfirmPauseAll(true);
              }
            }}
            disabled={busy}
            className={`flex min-h-[44px] items-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold ${
              confirmPauseAll
                ? 'border-danger/60 bg-danger/15 text-danger'
                : 'border-line bg-surface text-ink'
            }`}
          >
            <Power className="h-4 w-4" />
            {confirmPauseAll
              ? anyEnabled
                ? 'Confirmar: pausar tudo?'
                : 'Confirmar: retomar tudo?'
              : anyEnabled
                ? 'Pausar tudo'
                : 'Retomar tudo'}
          </button>
        )}
      </div>

      {showForm && (
        <form
          onSubmit={submitForm}
          className="mb-6 rounded-2xl border border-line bg-surface p-4 shadow-glow-violet"
        >
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-display text-lg font-bold">
              {editingId ? 'Editar agente' : 'Adicionar API'}
            </h2>
            <button
              type="button"
              aria-label="Fechar formulário"
              onClick={() => setShowForm(false)}
              className="rounded-lg border border-line p-2 text-muted"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mb-3">
            <label className={labelCls} htmlFor="preset">
              Provedor
            </label>
            <select
              id="preset"
              value={form.presetKey}
              onChange={(e) => applyPreset(e.target.value)}
              className={inputCls}
            >
              {API_PRESETS.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div className="mb-3">
            <label className={labelCls} htmlFor="displayName">
              Nome do agente
            </label>
            <input
              id="displayName"
              value={form.displayName}
              onChange={(e) => setForm((f) => ({ ...f, displayName: e.target.value }))}
              placeholder="Ex.: Gemini grátis"
              maxLength={60}
              className={inputCls}
            />
          </div>

          {form.providerKind === 'openai_compatible' && (
            <div className="mb-3">
              <label className={labelCls} htmlFor="baseUrl">
                URL base
              </label>
              <input
                id="baseUrl"
                value={form.baseUrl}
                onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
                placeholder="https://api.exemplo.com/v1"
                inputMode="url"
                className={inputCls}
              />
            </div>
          )}

          <div className="mb-3">
            <label className={labelCls} htmlFor="modelName">
              Modelo
            </label>
            <input
              id="modelName"
              value={form.modelName}
              onChange={(e) => setForm((f) => ({ ...f, modelName: e.target.value }))}
              placeholder={preset?.modelSuggestion ?? ''}
              maxLength={120}
              className={`${inputCls} font-mono`}
            />
            {preset?.modelHint && (
              <p className="mt-1 text-xs text-muted">{preset.modelHint}</p>
            )}
          </div>

          <div className="mb-3">
            <label className={labelCls} htmlFor="apiKey">
              Chave da API
            </label>
            <div className="relative">
              <input
                id="apiKey"
                type={showKey ? 'text' : 'password'}
                value={form.apiKey}
                onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
                placeholder={
                  editingId
                    ? 'Deixe em branco para manter a chave atual'
                    : 'Cole a chave aqui (nunca aparece depois)'
                }
                autoComplete="off"
                className={`${inputCls} pr-11 font-mono`}
              />
              <button
                type="button"
                aria-label={showKey ? 'Esconder chave' : 'Mostrar chave'}
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-muted"
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <div className="mb-3 grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls} htmlFor="dailyTokenLimit">
                Orçamento diário (tokens)
              </label>
              <input
                id="dailyTokenLimit"
                type="number"
                min={1000}
                max={100000000}
                step={1000}
                value={form.dailyTokenLimit}
                onChange={(e) => setForm((f) => ({ ...f, dailyTokenLimit: e.target.value }))}
                className={inputCls}
              />
              <p className="mt-1 text-xs text-muted">
                Seu controle de gasto — não é o limite do provedor. O limite
                real do modelo aparece no cartão do agente.
              </p>
            </div>
            <div>
              <label className={labelCls} htmlFor="priority">
                Prioridade
              </label>
              <input
                id="priority"
                type="number"
                min={0}
                max={10000}
                value={form.priority}
                onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value }))}
                className={inputCls}
              />
            </div>
          </div>

          <div className="mb-3 grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls} htmlFor="priceInPer1m">
                Preço entrada (US$ / 1M)
              </label>
              <input
                id="priceInPer1m"
                type="number"
                min={0}
                step="any"
                value={form.priceInPer1m}
                onChange={(e) => setForm((f) => ({ ...f, priceInPer1m: e.target.value }))}
                placeholder="Opcional"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls} htmlFor="priceOutPer1m">
                Preço saída (US$ / 1M)
              </label>
              <input
                id="priceOutPer1m"
                type="number"
                min={0}
                step="any"
                value={form.priceOutPer1m}
                onChange={(e) => setForm((f) => ({ ...f, priceOutPer1m: e.target.value }))}
                placeholder="Opcional"
                className={inputCls}
              />
            </div>
          </div>

          <div className="mb-4">
            <span className={labelCls}>Para que serve (só uma dica, não é cargo fixo)</span>
            <div className="flex flex-wrap gap-2">
              {CAPABILITY_LABELS.map((cap) => {
                const active = form.capabilities.includes(cap.key);
                return (
                  <button
                    key={cap.key}
                    type="button"
                    onClick={() =>
                      setForm((f) => ({
                        ...f,
                        capabilities: active
                          ? f.capabilities.filter((c) => c !== cap.key)
                          : [...f.capabilities, cap.key],
                      }))
                    }
                    className={`min-h-[40px] rounded-full border px-3 py-1.5 text-sm font-semibold ${
                      active
                        ? 'border-neon-cyan/60 bg-neon-cyan/15 text-neon-cyan'
                        : 'border-line bg-surface text-muted'
                    }`}
                  >
                    {cap.label}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="submit"
            disabled={busy || !secretConfigured}
            className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-neon-cyan to-neon-violet px-4 py-2.5 text-sm font-bold text-base shadow-glow disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
            {editingId ? 'Salvar alterações' : 'Cadastrar agente'}
          </button>
        </form>
      )}

      {agents.length === 0 && !loadError && (
        <div className="rounded-2xl border border-dashed border-line bg-surface/60 p-6 text-center">
          <KeyRound className="mx-auto mb-3 h-8 w-8 text-neon-cyan" />
          <p className="font-display text-lg font-bold">Nenhum agente ainda</p>
          <p className="mt-2 text-sm text-muted">
            Para começar, crie uma chave gratuita no Google AI Studio, toque em
            Adicionar API, escolha o preset Google Gemini e teste. O botão Testar
            pede só um OK ao modelo e já mostra se a chave funciona.
          </p>
        </div>
      )}

      <div className="space-y-3">
        {agents.map((agent) => {
          const chip = statusChip(agent.status);
          const color =
            agent.providerKind === 'openai_compatible'
              ? agentColor('openai', agent.displayName)
              : agentColor(agent.providerKind, agent.displayName);
          const result = testResults[agent.id];
          const pct = Math.min(agent.usedTodayPct, 100);
          return (
            <article
              key={agent.id}
              className="rounded-2xl border border-line bg-surface p-4"
            >
              <div className="flex items-start gap-3">
                <span
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-lg font-bold text-base"
                  style={{ backgroundColor: color }}
                >
                  {agentInitial(agent.displayName)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="truncate font-display text-base font-bold">
                      {agent.displayName}
                    </h2>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${chip.cls}`}
                    >
                      {chip.label}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-sm text-muted">
                    {providerLabel(agent.providerKind, agent.baseUrl)} ·{' '}
                    <span className="font-mono text-xs">{agent.modelName}</span>
                  </p>
                  <p className="mt-0.5 text-xs text-muted">
                    Chave …{agent.keyLast4} · prioridade {agent.priority}
                  </p>
                </div>
              </div>

              <div className="mt-3">
                <div className="flex items-center justify-between text-xs text-muted">
                  <span>
                    Hoje (orçamento): {formatTokens(agent.usedTodayTokens)} /{' '}
                    {formatTokens(agent.dailyTokenLimit)} tokens
                  </span>
                  <span className="font-mono">{agent.usedTodayPct}%</span>
                </div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-base">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-neon-cyan to-neon-violet transition-all"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                {agent.status === 'cooldown' && agent.cooldownUntil && (
                  <p className="mt-1 text-xs text-warn">
                    Em cooldown até {formatTime(agent.cooldownUntil)}.
                  </p>
                )}
              </div>

              <div className="mt-3 rounded-xl border border-line bg-base/60 p-3 text-xs">
                <p className="font-semibold text-ink">
                  Limites do provedor{' '}
                  {agent.limit ? (
                    <span className="ml-1 rounded-full border border-line px-2 py-0.5 text-[10px] font-semibold text-muted">
                      {agent.limit.source === 'learned' ? 'aprendido de erro' : 'documentado'}
                    </span>
                  ) : (
                    <span className="font-normal text-muted">
                      (desconhecido — o site aprende no primeiro erro do provedor)
                    </span>
                  )}
                </p>
                {agent.limit && (
                  <p className="mt-1 leading-relaxed text-muted">
                    Contexto:{' '}
                    {agent.limit.contextWindowTokens === null
                      ? 'desconhecido'
                      : `${formatTokens(agent.limit.contextWindowTokens)} tokens`}{' '}
                    · Saída máx.:{' '}
                    {agent.limit.maxOutputTokens === null
                      ? 'desconhecido'
                      : `${formatTokens(agent.limit.maxOutputTokens)} tokens`}{' '}
                    · TPM:{' '}
                    {agent.limit.tpmLimit === null ? 'desconhecido' : formatTokens(agent.limit.tpmLimit)}{' '}
                    · RPM:{' '}
                    {agent.limit.rpmLimit === null ? 'desconhecido' : formatTokens(agent.limit.rpmLimit)}
                    {agent.limit.tpdLimit !== null && (
                      <> · Dia: {formatTokens(agent.limit.tpdLimit)} tokens</>
                    )}
                  </p>
                )}
                {agent.limit?.sourceDetail && (
                  <p className="mt-1 text-[11px] leading-relaxed text-muted">
                    {agent.limit.sourceDetail}
                  </p>
                )}
                <p className="mt-1 text-[11px] text-muted">
                  O &quot;Hoje&quot; acima é o seu orçamento diário — controle
                  de gasto, não o limite do provedor. O turno já respeita o
                  TPM conhecido: pedido + teto de saída cabem no limite.
                </p>
              </div>

              {result && (
                <div
                  className={`mt-3 rounded-xl border p-3 text-sm ${
                    result.ok
                      ? 'border-success/40 bg-success/10 text-success'
                      : 'border-danger/40 bg-danger/10 text-danger'
                  }`}
                >
                  {result.ok ? (
                    <p className="flex items-center gap-2 font-semibold">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      Funcionou: o modelo respondeu {result.text ?? 'OK'}.
                    </p>
                  ) : (
                    <>
                      <p className="font-semibold">{result.error}</p>
                      {result.errorDetail && (
                        <p className="mt-1 break-words font-mono text-xs opacity-80">
                          {result.errorDetail}
                        </p>
                      )}
                    </>
                  )}
                  {result.latencyMs !== undefined && (
                    <p className="mt-1 text-xs opacity-80">
                      {result.latencyMs} ms
                      {result.inputTokens !== undefined &&
                        ` · ${result.inputTokens} tokens de entrada + ${result.outputTokens ?? 0} de saída`}
                      {result.costUsd !== undefined &&
                        ` · custo ${formatCost(result.costUsd)}`}
                    </p>
                  )}
                </div>
              )}

              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => testAgent(agent.id)}
                  disabled={testingId === agent.id || !secretConfigured || !agent.isEnabled}
                  className="flex min-h-[40px] items-center gap-1.5 rounded-xl bg-gradient-to-r from-neon-cyan to-neon-violet px-3 py-2 text-xs font-bold text-base disabled:opacity-40"
                >
                  {testingId === agent.id ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <FlaskConical className="h-4 w-4" />
                  )}
                  Testar
                </button>
                <button
                  type="button"
                  onClick={() => openEdit(agent)}
                  className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-semibold"
                >
                  <Pencil className="h-4 w-4" />
                  Editar
                </button>
                <button
                  type="button"
                  onClick={() => toggleEnabled(agent)}
                  className="flex min-h-[40px] items-center gap-1.5 rounded-xl border border-line bg-elevated px-3 py-2 text-xs font-semibold"
                >
                  {agent.isEnabled ? (
                    <Pause className="h-4 w-4" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  {agent.isEnabled ? 'Pausar' : 'Retomar'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (confirmDeleteId === agent.id) {
                      void removeAgent(agent.id);
                    } else {
                      setConfirmDeleteId(agent.id);
                    }
                  }}
                  className={`flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold ${
                    confirmDeleteId === agent.id
                      ? 'border-danger/60 bg-danger/15 text-danger'
                      : 'border-line bg-elevated text-muted'
                  }`}
                >
                  <Trash2 className="h-4 w-4" />
                  {confirmDeleteId === agent.id ? 'Confirmar apagar?' : 'Apagar'}
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </main>
  );
}
