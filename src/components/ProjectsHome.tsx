'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { ProjectSummary } from '@/lib/projects/store';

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

export function ProjectsHome({
  initialProjects,
  loadError,
}: {
  initialProjects: ProjectSummary[];
  loadError: string | null;
}) {
  const router = useRouter();
  const [projects, setProjects] = useState<ProjectSummary[]>(initialProjects);
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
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
        body: JSON.stringify({ title, prompt }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Não foi possível criar o projeto.');
        setBusy(false);
        return;
      }
      router.push(`/p/${data.id}`);
    } catch {
      setError('Falha de conexão ao criar o projeto.');
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setError(null);
    const res = await fetch(`/api/projects/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? 'Não foi possível apagar o projeto.');
      return;
    }
    setProjects((list) => list.filter((p) => p.id !== id));
    setConfirmDeleteId(null);
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 px-4 py-6">
      <header>
        <h1 className="text-2xl font-bold text-slate-100">Multi-IA Game Studio</h1>
        <p className="mt-1 text-sm text-slate-400">
          Seus projetos ficam salvos. Feche o app e volte quando quiser.
        </p>
      </header>

      {loadError && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200">
          Não consegui carregar os projetos: {loadError}. Se for a primeira vez, rode o arquivo
          supabase/studio_projects.sql no SQL Editor do Supabase.
        </div>
      )}

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <h2 className="text-base font-semibold text-slate-100">Novo projeto</h2>
        <form onSubmit={createNew} className="mt-3 flex flex-col gap-3">
          <label htmlFor="title" className="text-sm text-slate-300">
            Nome do jogo
          </label>
          <input
            id="title"
            type="text"
            maxLength={80}
            required
            value={title}
            onChange={(ev) => setTitle(ev.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-base text-slate-100 outline-none focus:border-sky-400"
          />
          <label htmlFor="prompt" className="text-sm text-slate-300">
            O que você quer criar
          </label>
          <textarea
            id="prompt"
            rows={4}
            maxLength={2000}
            value={prompt}
            onChange={(ev) => setPrompt(ev.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-3 text-base text-slate-100 outline-none focus:border-sky-400"
          />
          <p className="text-xs text-amber-300">
            Por enquanto o estúdio ainda constrói o Pong de demonstração. O planejador que
            transforma o seu pedido em tarefas é o próximo passo.
          </p>
          <button
            type="submit"
            disabled={busy || !title.trim()}
            className="rounded-lg bg-sky-500 px-4 py-3 text-base font-semibold text-slate-950 active:scale-[0.98] disabled:opacity-50"
          >
            {busy ? 'Criando...' : 'Criar projeto'}
          </button>
        </form>
        {error && <p className="mt-3 text-sm text-rose-300">{error}</p>}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold text-slate-100">Seus projetos</h2>
        {projects.length === 0 && (
          <p className="text-sm text-slate-400">Nenhum projeto ainda. Crie o primeiro acima.</p>
        )}
        {projects.map((p) => (
          <div key={p.id} className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
            <Link href={`/p/${p.id}`} className="block">
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-base font-semibold text-sky-300">{p.title}</h3>
                <span className="shrink-0 rounded-full bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                  {statusLabel(p.status)}
                </span>
              </div>
              {p.prompt && <p className="mt-1 line-clamp-2 text-sm text-slate-400">{p.prompt}</p>}
              <p className="mt-2 text-xs text-slate-500">
                {p.progressDone}/{p.progressTotal} tarefas · atualizado em {formatDate(p.updatedAt)}
              </p>
            </Link>
            <div className="mt-3 flex justify-end">
              {confirmDeleteId === p.id ? (
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-rose-300">Apagar para sempre?</span>
                  <button
                    onClick={() => remove(p.id)}
                    className="rounded bg-rose-500 px-2 py-1 font-semibold text-slate-950"
                  >
                    Sim, apagar
                  </button>
                  <button
                    onClick={() => setConfirmDeleteId(null)}
                    className="rounded border border-slate-700 px-2 py-1 text-slate-300"
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <button
                  onClick={() => setConfirmDeleteId(p.id)}
                  className="text-xs text-slate-500 underline"
                >
                  Apagar
                </button>
              )}
            </div>
          </div>
        ))}
      </section>
    </main>
  );
}
