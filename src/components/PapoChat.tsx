'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { KeyRound, Loader2, SendHorizonal, Users } from 'lucide-react';
import { agentColor, agentInitial } from '@/lib/agents/colors';
import type { AgentWithUsage } from '@/lib/agents/store';
import type { ChatMessageRow } from '@/lib/chat/store';

function colorFor(providerKind: string, displayName: string): string {
  return providerKind === 'openai_compatible'
    ? agentColor('openai', displayName)
    : agentColor(providerKind, displayName);
}

function isInCooldown(agent: AgentWithUsage, now = Date.now()): boolean {
  return agent.cooldownUntil !== null && new Date(agent.cooldownUntil).getTime() > now;
}

export function PapoChat({
  initialMessages,
  initialAgents,
}: {
  initialMessages: ChatMessageRow[];
  initialAgents: AgentWithUsage[];
}) {
  const [messages, setMessages] = useState<ChatMessageRow[]>(initialMessages);
  const [agents] = useState<AgentWithUsage[]>(initialAgents);
  const [selected, setSelected] = useState<string>('all');
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedNote, setFailedNote] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const byId = new Map(agents.map((a) => [a.id, a]));
  const enabledAgents = agents.filter((a) => a.isEnabled);

  async function refresh() {
    try {
      const res = await fetch('/api/papo');
      const data = await res.json();
      if (res.ok && Array.isArray(data.messages)) setMessages(data.messages);
    } catch {
      /* mantém o que já está na tela */
    }
  }

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, sending]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const content = input.trim();
    if (!content || sending) return;
    setInput('');
    setError(null);
    setFailedNote(null);
    setSending(true);
    try {
      const res = await fetch('/api/papo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content, agentId: selected }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? 'Não consegui enviar a mensagem.');
      } else if (Array.isArray(data.errors) && data.errors.length > 0) {
        setFailedNote(
          data.errors.map((x: { name: string }) => x.name).join(', ') +
            ' não conseguiu responder agora.'
        );
      }
    } catch {
      setError('Falha de conexão. Verifique a internet e tente de novo.');
    } finally {
      setSending(false);
      await refresh();
    }
  }

  if (agents.length === 0) {
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 px-4 pb-28 pt-6">
        <header>
          <h1 className="font-display text-2xl font-bold tracking-wide">Papo</h1>
          <p className="mt-1 text-sm text-muted">
            Converse com as IAs como amigos, sem falar de projeto.
          </p>
        </header>
        <section className="rounded-2xl border border-line bg-surface/80 p-5 text-center">
          <KeyRound className="mx-auto h-8 w-8 text-neon-cyan" />
          <p className="mt-3 font-semibold">Nenhuma IA cadastrada ainda</p>
          <p className="mt-1 text-sm text-muted">
            Para conversar, cadastre uma API na aba APIs e teste a chave.
          </p>
          <Link
            href="/apis"
            className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-gradient-to-r from-neon-cyan to-neon-violet px-4 py-2 text-sm font-bold text-base"
          >
            Cadastrar minha primeira API
          </Link>
        </section>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col px-4 pb-28 pt-6">
      <header>
        <h1 className="font-display text-2xl font-bold tracking-wide">Papo</h1>
        <p className="mt-1 text-sm text-muted">
          Converse com as IAs como amigos, sem falar de projeto.
        </p>
      </header>

      {/* Quem responde */}
      <div className="mt-4 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Quem responde">
        <button
          type="button"
          onClick={() => setSelected('all')}
          className={`flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-bold ${
            selected === 'all'
              ? 'border-neon-cyan bg-neon-cyan/15 text-neon-cyan'
              : 'border-line bg-surface text-muted'
          }`}
        >
          <Users className="h-4 w-4" />
          Todos
        </button>
        {agents.map((agent) => {
          const disabled = !agent.isEnabled || isInCooldown(agent);
          const active = selected === agent.id;
          return (
            <button
              key={agent.id}
              type="button"
              disabled={disabled}
              onClick={() => setSelected(agent.id)}
              title={
                !agent.isEnabled
                  ? 'Agente pausado'
                  : isInCooldown(agent)
                    ? 'Agente em cooldown'
                    : agent.displayName
              }
              className={`flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full border px-3 py-2 text-xs font-bold disabled:opacity-40 ${
                active
                  ? 'border-neon-cyan bg-neon-cyan/15 text-neon-cyan'
                  : 'border-line bg-surface text-muted'
              }`}
            >
              <span
                className="inline-block h-3 w-3 rounded-full"
                style={{
                  backgroundColor: colorFor(agent.providerKind, agent.displayName),
                }}
              />
              {agent.displayName}
            </button>
          );
        })}
      </div>

      {/* Mensagens */}
      {messages.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-line bg-surface/80 p-5 text-center">
          <p className="font-semibold">O papo está vazio por aqui</p>
          <p className="mt-1 text-sm text-muted">
            Diga oi para {enabledAgents.length > 1 ? 'as IAs' : 'a IA'} — elas respondem de
            verdade agora.
          </p>
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          {messages.map((m) => {
            if (m.authorType === 'user') {
              return (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm border border-neon-cyan/30 bg-elevated px-3.5 py-2.5 text-sm leading-relaxed">
                    {m.content}
                  </div>
                </div>
              );
            }
            const agent = m.agentId ? byId.get(m.agentId) : undefined;
            const color = agent
              ? colorFor(agent.providerKind, agent.displayName)
              : agentColor('', m.authorName);
            return (
              <div key={m.id} className="flex items-start gap-2.5">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold text-base"
                  style={{ backgroundColor: color }}
                  aria-label={m.authorName}
                >
                  {agentInitial(m.authorName)}
                </span>
                <div className="min-w-0 max-w-[85%]">
                  <p className="mb-0.5 text-xs font-semibold" style={{ color }}>
                    {m.authorName}
                  </p>
                  <div className="rounded-2xl rounded-tl-sm border border-line bg-surface px-3.5 py-2.5 text-sm leading-relaxed">
                    {m.content}
                  </div>
                </div>
              </div>
            );
          })}
          {sending && (
            <div className="flex items-center gap-2 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" />
              Pensando…
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      )}

      {error && (
        <p className="mt-4 rounded-xl border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
          {error}
        </p>
      )}
      {failedNote && (
        <p className="mt-4 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm text-warn">
          {failedNote}
        </p>
      )}

      {/* Campo de texto fixo acima da barra inferior */}
      <form
        onSubmit={send}
        className="sticky bottom-[72px] z-30 mt-6 flex gap-2 border-t border-line bg-base/95 pb-2 pt-3 backdrop-blur"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          maxLength={2000}
          placeholder="Escreva aqui…"
          aria-label="Mensagem para as IAs"
          className="min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink placeholder:text-muted/60 focus:border-neon-cyan focus:outline-none"
        />
        <button
          type="submit"
          disabled={sending || input.trim() === ''}
          aria-label="Enviar mensagem"
          className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl bg-gradient-to-r from-neon-cyan to-neon-violet text-base disabled:opacity-40"
        >
          <SendHorizonal className="h-5 w-5" />
        </button>
      </form>
    </main>
  );
}
