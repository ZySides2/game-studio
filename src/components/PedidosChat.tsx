import { useEffect, useRef, useState } from 'react';
import { Send, Loader2, User, Bot, Play } from 'lucide-react';
import type { ProjectMessageRow } from '@/lib/chat/project';
import { postAi } from '@/lib/ai-backend';
import { isApprovalMessage } from '@/lib/live/approval';

interface Props {
  projectId: string;
  /** Bumps quando o turno/planejador muda o estado, para recarregar. */
  refreshKey?: number;
  /** Chamado quando um plano foi criado: a página recarrega tarefas/agentes. */
  onPlanDone?: () => void;
  /** Avisa a página que algo está trabalhando (mostra no cabeçalho). */
  onWorkingChange?: (note: string | null) => void;
  /** Há tarefas pendentes para construir (mostra o botão "Começar a construir"). */
  hasPendingTasks?: boolean;
  /** Um turno está rodando ou aguardando o teste (esconde o botão). */
  turnRunning?: boolean;
  /** Dispara o primeiro turno (o início automático e o botão usam isto). */
  onStartBuild?: () => void;
}

export function PedidosChat({ projectId, refreshKey, onPlanDone, onWorkingChange, hasPendingTasks, turnRunning, onStartBuild }: Props) {
  const [messages, setMessages] = useState<ProjectMessageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/pedidos?projectId=${encodeURIComponent(projectId)}`);
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setError((data as { error?: string }).error ?? 'Não consegui carregar os pedidos.');
          return;
        }
        setMessages((data.messages ?? []) as ProjectMessageRow[]);
        setError(null);
      } catch {
        if (!cancelled) setError('Sem conexão. Tente recarregar.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [projectId, refreshKey]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length]);

  async function send() {
    const content = draft.trim();
    if (!content || sending) return;
    setSending(true);
    setSendError(null);
    setDraft('');
    // "Sim / aprovo / pode começar" não planeja nada: é a ordem de
    // construir — o servidor devolve a ação e o turno dispara sozinho.
    const isApproval = isApprovalMessage(content);
    onWorkingChange?.(isApproval ? 'Começando a construir…' : 'Planejando…');
    // Mensagem otimista da usuária enquanto o planejador trabalha.
    const optimistic: ProjectMessageRow = {
      id: `local-${Date.now()}`,
      authorType: 'user',
      agentId: null,
      authorName: 'Você',
      content,
      createdAt: new Date().toISOString(),
      meta: {},
      providerKind: null,
    };
    setMessages((m) => [...m, optimistic]);
    try {
      const res = await postAi('/api/pedidos', 'planejar', { projectId, content });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSendError(
          (data as { error?: string }).error ??
            'O planejador demorou demais e não respondeu. Tente de novo.'
        );
        // Recarrega para mostrar o motivo que o servidor gravou no chat e
        // tirar a mensagem otimista (sem isso ela duplica a cada tentativa).
        try {
          const reload = await fetch(`/api/pedidos?projectId=${encodeURIComponent(projectId)}`);
          const reloaded = await reload.json().catch(() => ({}));
          if (reload.ok) setMessages((reloaded.messages ?? []) as ProjectMessageRow[]);
          else setMessages((m) => m.filter((x) => x.id !== optimistic.id));
        } catch {
          setMessages((m) => m.filter((x) => x.id !== optimistic.id));
        }
        return;
      }
      // Recarrega para trazer o resumo do planejador no chat.
      const reload = await fetch(`/api/pedidos?projectId=${encodeURIComponent(projectId)}`);
      const reloaded = await reload.json().catch(() => ({}));
      if (reload.ok) setMessages((reloaded.messages ?? []) as ProjectMessageRow[]);
      // O plano existe no servidor: atualiza tarefas e agentes da página.
      onPlanDone?.();
      const action = (data as { action?: string | null }).action ?? null;
      // Aprovação: o servidor não planejou nada — dispara o turno com as
      // tarefas pendentes (ou avisa que não há nada para construir).
      if (action === 'start_turn') {
        onStartBuild?.();
        return;
      }
      if (action === 'no_tasks') {
        return;
      }
      // Rodada de revisão: outra IA corrige o plano e APLICA os ajustes
      // (não pergunta nada). O turno só começa depois dela — se ela
      // falhar, o plano continua valendo e o turno começa mesmo assim.
      setReviewing(true);
      onWorkingChange?.('Outra IA revisando o plano…');
      try {
        await postAi(
          '/api/review',
          'revisar',
          {
            projectId,
            plannerAgentId: (data as { agentId?: string | null }).agentId ?? null,
            request: content,
          },
          { signal: AbortSignal.timeout(60000) },
        );
      } catch {
        /* a revisão é um extra; o plano continua valendo */
      } finally {
        setReviewing(false);
      }
      // A revisão pode ter mudado as tarefas: recarrega antes de começar.
      onPlanDone?.();
      // Início automático: o plano criou tarefas, então o primeiro turno
      // dispara sozinho — sem tocar em "Executar Próximo Turno" e sem
      // depender do "Continuar sozinho". A continuação automática assume
      // os turnos seguintes.
      const newTasks = (data as { tasks?: unknown[] }).tasks;
      if (Array.isArray(newTasks) && newTasks.length > 0) {
        onStartBuild?.();
      }
    } catch {
      setSendError('Sem conexão. Tente de novo.');
    } finally {
      setSending(false);
      onWorkingChange?.(null);
    }
  }

  if (loading) {
    return (
      <div className="py-10 text-center text-sm text-muted">Carregando pedidos…</div>
    );
  }

  return (
    <div className="flex min-h-0 flex-col">
      {error && (
        <div className="mb-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
          {error}
        </div>
      )}
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pb-2">
        {messages.length === 0 && (
          <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-sm text-muted">
            Nenhum pedido ainda. Descreva o jogo que você quer — por exemplo, “faça um
            Pong simples” — e o planejador cria as tarefas.
          </p>
        )}
        {messages.map((m) => {
          const mine = m.authorType === 'user';
          return (
            <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                  mine
                    ? 'rounded-br-sm bg-accent text-on-accent'
                    : 'rounded-bl-sm border border-line bg-surface text-ink'
                }`}
              >
                <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold opacity-80">
                  {mine ? <User className="h-3 w-3" /> : <Bot className="h-3 w-3" />}
                  {m.authorName}
                  <span className="font-normal opacity-70">
                    {new Date(m.createdAt).toLocaleTimeString('pt-BR', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
                <p className="whitespace-pre-wrap">{m.content}</p>
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>

      {sending && !reviewing && (
        <p className="flex items-center gap-1.5 py-2 text-xs text-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Planejador criando as tarefas…
        </p>
      )}
      {reviewing && (
        <p className="flex items-center gap-1.5 py-2 text-xs text-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          Outra IA revisando o plano…
        </p>
      )}
      {sendError && (
        <p className="py-1 text-xs text-danger">{sendError}</p>
      )}

      {hasPendingTasks && !turnRunning && !sending && (
        <div className="mb-3">
          <button
            type="button"
            onClick={() => onStartBuild?.()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-neon-cyan to-neon-violet px-4 py-3 text-sm font-bold text-base hover:opacity-90"
          >
            <Play className="h-4 w-4" />
            Começar a construir
          </button>
          <p className="mt-1.5 text-center text-[11px] text-muted">
            As IAs constroem as tarefas pendentes até terminar.
          </p>
        </div>
      )}

      <div className="flex items-end gap-2 border-t border-line pt-3">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          rows={2}
          maxLength={2000}
          placeholder="Descreva o jogo ou a mudança que você quer…"
          className="min-h-[44px] flex-1 resize-none rounded-xl border border-line bg-surface px-3 py-2.5 text-sm text-ink placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-accent/60"
        />
        <button
          type="button"
          onClick={() => void send()}
          disabled={sending || !draft.trim()}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent text-on-accent disabled:opacity-40"
          aria-label="Enviar pedido"
        >
          <Send className="h-4.5 w-4.5" />
        </button>
      </div>
    </div>
  );
}
