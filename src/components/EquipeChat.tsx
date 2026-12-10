import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { Bot, Flag, ArrowRightLeft, AlertTriangle, FlaskConical, CheckCircle2, ClipboardList, RefreshCcw, MessageSquareText, Cpu } from 'lucide-react';
import { agentColor } from '@/lib/agents/colors';
import type { AgentWithUsage } from '@/lib/agents/store';
import type { EquipeTag, ProjectMessageRow } from '@/lib/chat/project';

const STATUS_LABEL: Record<AgentWithUsage['status'], string> = {
  available: 'disponível',
  warning: 'quase no limite',
  exhausted: 'orçamento esgotado',
  cooldown: 'em cooldown',
  paused: 'pausado',
};

interface Props {
  projectId: string;
  /** Bumps quando o turno/planejador muda o estado, para recarregar. */
  refreshKey?: number;
}

const TAG_LABELS: Record<EquipeTag, string> = {
  assumiu: 'assumiu',
  bastao: 'passou o bastão',
  risco: 'risco',
  teste_falhou: 'teste falhou',
  concluida: 'concluída',
  planejamento: 'planejamento',
  estrategia: 'mudou a estratégia',
  revisao: 'revisão',
  sistema: 'sistema',
};

const TAG_STYLES: Record<EquipeTag, string> = {
  assumiu: 'bg-accent/15 text-accent border-accent/30',
  bastao: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  risco: 'bg-warn/15 text-warn border-warn/30',
  teste_falhou: 'bg-danger/15 text-danger border-danger/30',
  concluida: 'bg-success/15 text-success border-success/30',
  planejamento: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
  estrategia: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  revisao: 'bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30',
  sistema: 'bg-elevated text-muted border-line',
};

const TAG_ICONS: Record<EquipeTag, ReactNode> = {
  assumiu: <Flag className="h-3 w-3" />,
  bastao: <ArrowRightLeft className="h-3 w-3" />,
  risco: <AlertTriangle className="h-3 w-3" />,
  teste_falhou: <FlaskConical className="h-3 w-3" />,
  concluida: <CheckCircle2 className="h-3 w-3" />,
  planejamento: <ClipboardList className="h-3 w-3" />,
  estrategia: <RefreshCcw className="h-3 w-3" />,
  revisao: <MessageSquareText className="h-3 w-3" />,
  sistema: <Cpu className="h-3 w-3" />,
};

export function EquipeChat({ projectId, refreshKey }: Props) {
  const [messages, setMessages] = useState<ProjectMessageRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [team, setTeam] = useState<AgentWithUsage[] | null>(null);

  // Quem está realmente no projeto: lista viva de /api/agents (não o
  // instantâneo guardado no estado do jogo, que fica desatualizado).
  useEffect(() => {
    let cancelled = false;
    async function loadTeam() {
      try {
        const res = await fetch('/api/agents');
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok) setTeam((data.agents ?? []) as AgentWithUsage[]);
      } catch {
        /* a lista da equipe é um extra; o chat continua sem ela */
      }
    }
    void loadTeam();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch(`/api/equipe?projectId=${encodeURIComponent(projectId)}`);
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) {
          setError((data as { error?: string }).error ?? 'Não consegui carregar a equipe.');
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

  if (loading) {
    return <div className="py-10 text-center text-sm text-muted">Carregando equipe…</div>;
  }

  return (
    <div className="space-y-3">
      {team !== null && (
        <div className="rounded-2xl border border-line bg-surface px-3.5 py-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-ink">Equipe do projeto</h3>
            <Link href="/apis" className="text-[11px] font-semibold text-accent underline">
              Gerenciar em APIs
            </Link>
          </div>
          {team.length === 0 ? (
            <p className="text-xs text-muted">
              Nenhuma IA cadastrada ainda. Cadastre uma API para montar a equipe.
            </p>
          ) : (
            <ul className="space-y-2">
              {team.map((a) => {
                const pct = Math.min(100, Math.round(a.usedTodayPct));
                return (
                  <li key={a.id} className="flex items-center gap-2 text-xs">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: agentColor(a.providerKind, a.displayName) }}
                    />
                    <Cpu className="h-3.5 w-3.5 shrink-0 text-muted" />
                    <span className="font-semibold text-ink">{a.displayName}</span>
                    <span className="truncate text-muted">{a.modelName}</span>
                    <span
                      className={`ml-auto shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                        a.status === 'available'
                          ? 'border-success/40 bg-success/10 text-success'
                          : a.status === 'warning'
                            ? 'border-warn/40 bg-warn/10 text-warn'
                            : 'border-danger/40 bg-danger/10 text-danger'
                      }`}
                    >
                      {STATUS_LABEL[a.status]}
                    </span>
                    <span className="shrink-0 text-[11px] text-muted">{pct}% hoje</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
          {error}
        </div>
      )}
      {messages.length === 0 && (
        <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-sm text-muted">
          A equipe ainda não falou nada. Faça um pedido e rode o primeiro turno para ver
          quem assumiu cada tarefa aqui.
        </p>
      )}
      {messages.map((m) => {
        const color = agentColor(m.providerKind ?? m.authorName, m.authorName);
        const tag =
          typeof m.meta.tag === 'string' && m.meta.tag in TAG_LABELS
            ? (m.meta.tag as EquipeTag)
            : undefined;
        return (
          <div key={m.id} className="flex gap-2.5">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white"
              style={{ backgroundColor: color }}
              title={m.authorName}
            >
              <Bot className="h-4 w-4" />
            </div>
            <div className="min-w-0 flex-1 rounded-2xl rounded-tl-sm border border-line bg-surface px-3.5 py-2.5">
              <div className="mb-1 flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold" style={{ color }}>
                  {m.authorName}
                </span>
                {tag && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${TAG_STYLES[tag]}`}
                  >
                    {TAG_ICONS[tag]}
                    {TAG_LABELS[tag]}
                  </span>
                )}
                <span className="text-[11px] text-muted">
                  {new Date(m.createdAt).toLocaleTimeString('pt-BR', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-ink">
                {m.content}
              </p>
            </div>
          </div>
        );
      })}
      <p className="pt-1 text-center text-[11px] text-muted">
        Somente leitura — as IAs conversam aqui entre si, sem custo extra.
      </p>
    </div>
  );
}
