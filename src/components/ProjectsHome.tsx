'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, X, Gamepad2 } from 'lucide-react';
import type { ProjectSummary } from '@/lib/projects/store';
import { AgentDot } from '@/components/AgentDot';
import { agentInitial } from '@/lib/agents/colors';

function formatDate(iso: string): string {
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

function statusLabel(status: string): string {
  if (status === 'completed') return 'Concluído';
  if (status === 'paused') return 'Pausado';
  return 'Em andamento';
}

const COVER_GRADIENTS = [
  'from-[#141733] via-[#1b1440] to-[#0e1020]',
  'from-[#0e1a2b] via-[#0f2a2e] to-[#0e1020]',
  'from-[#241031] via-[#2b1040] to-[#0e1020]',
];

function coverGradient(title: string): string {
  let hash = 0;
  for (let i = 0; i < title.length; i++) hash = (hash * 31 + title.charCodeAt(i)) >>> 0;
  return COVER_GRADIENTS[hash % COVER_GRADIENTS.length];
}

export function ProjectsHome({
  initialProjects,
  loadError,
}: {
  initialProjects: ProjectSummary[];
  loadError: string | null;
}) {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectSummary[]>(initialProjects);
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [example, setExample] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  async function createNew(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await fetch('/api/projects', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title, prompt, example }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Não foi possível criar o jogo.');
        setBusy(false);
        return;
      }
      // O pedido digitado na criação antes só virava a descrição do jogo e
      // nada acontecia: o planejador só rodava na aba Pedidos. Agora o pedido
      // inicial já dispara o planejador sozinho (sem travar a navegação).
      if (data.id && prompt.trim()) {
        fetch('/api/pedidos', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId: data.id, content: prompt.trim() }),
        }).catch(() => {});
      }
      router.push(`/p/${data.id}`);
    } catch {
      setError('Falha de conexão ao criar o jogo.');
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setError(null);
    const res = await fetch(`/api/projects/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? 'Não foi possível apagar o jogo.');
      return;
    }
    setProjects((list) => list.filter((p) => p.id !== id));
    setConfirmDeleteId(null);
  }

  return (
    <main className="mx-auto min-h-screen max-w-4xl px-4 pb-28 pt-6">
      <header className="mb-5">
        <h1 className="font-display text-2xl font-bold tracking-wide">
          Meus <span className="text-neon-cyan">jogos</span>
        </h1>
        <p className="mt-1 text-sm text-muted">
          {projects.length === 0
            ? 'Nenhum jogo ainda. Toque no + para criar o primeiro.'
            : `${projects.length} ${projects.length === 1 ? 'jogo salvo' : 'jogos salvos'}. Nada se perde: pode fechar e voltar depois.`}
        </p>
      </header>

      {loadError && (
        <div className="mb-4 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
          Não consegui carregar os jogos: {loadError}. Se for a primeira vez, rode o arquivo
          supabase/studio_projects.sql no SQL Editor do Supabase.
        </div>
      )}
      {error && (
        <div className="mb-4 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
          {error}
        </div>
      )}

      {projects.length === 0 && !loadError && (
        <div className="rounded-2xl border border-dashed border-line bg-surface/60 p-8 text-center">
          <Gamepad2 className="mx-auto h-10 w-10 text-neon-violet" />
          <p className="mt-3 text-sm text-muted">
            Sua biblioteca está vazia. Crie um jogo de exemplo para ver o estúdio trabalhando,
            ou guarde uma ideia para o planejador construir depois.
          </p>
        </div>
      )}

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {projects.map((p) => {
          const pct =
            p.progressTotal > 0 ? Math.round((p.progressDone / p.progressTotal) * 100) : 0;
          return (
            <article
              key={p.id}
              className="group overflow-hidden rounded-2xl border border-line bg-surface/80 transition-all hover:border-neon-cyan/50 hover:shadow-glow"
            >
              <Link href={`/p/${p.id}`} className="block">
                <div
                  className={`relative flex aspect-[16/10] items-center justify-center overflow-hidden bg-gradient-to-br ${coverGradient(p.title)}`}
                >
                  {p.coverDataUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={p.coverDataUrl}
                      alt={`Capa de ${p.title}`}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="font-display text-5xl font-black text-ink/25">
                      {agentInitial(p.title)}
                    </span>
                  )}
                  <span className="absolute right-2 top-2 rounded-full bg-base/80 px-2 py-0.5 text-[11px] font-medium text-ink backdrop-blur">
                    {statusLabel(p.status)}
                  </span>
                </div>
                <div className="p-3">
                  <h3 className="line-clamp-1 text-sm font-semibold text-ink">{p.title}</h3>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-elevated">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-neon-cyan to-neon-violet transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <p className="mt-2 text-[11px] text-muted">
                    {p.progressDone}/{p.progressTotal} tarefas · {pct}%
                  </p>
                  <p className="mt-0.5 text-[11px] text-muted">
                    Última atividade: {formatDate(p.updatedAt)}
                  </p>
                  {p.agents.length > 0 && (
                    <div className="mt-2 flex items-center">
                      {p.agents.map((a, i) => (
                        <span key={a.id} className={i > 0 ? '-ml-1' : ''}>
                          <AgentDot displayName={a.displayName} provider={a.provider} />
                        </span>
                      ))}
                      <span className="ml-2 text-[11px] text-muted">
                        {p.agents.map((a) => a.displayName).join(', ')}
                      </span>
                    </div>
                  )}
                </div>
              </Link>
              <div className="flex justify-end px-3 pb-3">
                {confirmDeleteId === p.id ? (
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-danger">Apagar para sempre?</span>
                    <button
                      onClick={() => remove(p.id)}
                      className="rounded bg-danger px-2 py-1 font-semibold text-base"
                    >
                      Sim, apagar
                    </button>
                    <button
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded border border-line px-2 py-1 text-muted"
                    >
                      Cancelar
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setConfirmDeleteId(p.id)}
                    className="text-xs text-muted underline"
                  >
                    Apagar
                  </button>
                )}
              </div>
            </article>
          );
        })}
      </section>

      <button
        onClick={() => setShowForm(true)}
        aria-label="Novo jogo"
        className="fixed bottom-24 right-4 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-r from-neon-cyan to-neon-violet text-base shadow-glow-violet transition-transform active:scale-95"
      >
        <Plus className="h-7 w-7" />
      </button>

      {showForm && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-4 sm:items-center"
          onClick={() => setShowForm(false)}
        >
          <div
            role="dialog"
            aria-label="Novo jogo"
            className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-glow-violet"
            onClick={(ev) => ev.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between">
              <h2 className="font-display text-lg font-bold">Novo jogo</h2>
              <button
                onClick={() => setShowForm(false)}
                aria-label="Fechar"
                className="rounded-lg border border-line p-1.5 text-muted hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={createNew} className="flex flex-col gap-3">
              <label htmlFor="title" className="text-sm font-medium text-ink">
                Nome do jogo
              </label>
              <input
                id="title"
                type="text"
                maxLength={80}
                required
                value={title}
                onChange={(ev) => setTitle(ev.target.value)}
                className="rounded-lg border border-line bg-base px-3 py-3 text-base text-ink outline-none focus:border-neon-cyan"
              />
              <label htmlFor="prompt" className="text-sm font-medium text-ink">
                O que você quer criar
              </label>
              <textarea
                id="prompt"
                rows={4}
                maxLength={2000}
                value={prompt}
                onChange={(ev) => setPrompt(ev.target.value)}
                className="rounded-lg border border-line bg-base px-3 py-3 text-base text-ink outline-none focus:border-neon-cyan"
              />
              <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-line bg-elevated/60 px-3 py-3 text-sm">
                <input
                  type="checkbox"
                  checked={example}
                  onChange={(ev) => setExample(ev.target.checked)}
                  className="h-5 w-5 accent-[#22e3ff]"
                />
                <span>
                  <span className="font-semibold text-ink">Jogo de exemplo (Pong)</span>
                  <span className="block text-xs text-muted">
                    Começa com o Pong pronto para testar o estúdio.
                  </span>
                </span>
              </label>
              {!example && (
                <p className="text-xs leading-relaxed text-warn">
                  Sem o exemplo, o jogo fica guardado na biblioteca com o seu pedido. O
                  planejador, que transforma pedidos em tarefas, chega na Fase 4.
                </p>
              )}
              <button
                type="submit"
                disabled={busy || !title.trim()}
                className="mt-1 rounded-lg bg-gradient-to-r from-neon-cyan to-neon-violet px-4 py-3 text-base font-bold text-base active:scale-[0.98] disabled:opacity-50"
              >
                {busy ? 'Criando...' : 'Criar jogo'}
              </button>
            </form>
            {error && <p className="mt-3 text-sm text-danger">{error}</p>}
          </div>
        </div>
      )}
    </main>
  );
}
