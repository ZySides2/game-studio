import { NextRequest, NextResponse } from 'next/server';
import { getUserClient } from '@/lib/auth/server';
import { decryptApiKey, KeysSecretMissingError } from '@/lib/crypto/keys';
import {
  applyCircuitBreaker,
  computeCostUsd,
  getAgentWithKey,
  listAgents,
  recordUsageEvent,
  todayUsageByAgent,
  updateAgent,
  type AgentRow,
} from '@/lib/agents/store';
import { insertPapoMessage, listPapoMessages } from '@/lib/chat/store';
import {
  errorCodeOf,
  invoke,
  translateErrorCode,
  type AgentConfig,
} from '@/lib/providers/adapters';

/**
 * Papo global com IA real (Fase 3). Sem streaming.
 *
 * Plano Hobby da Vercel: funções serverless morrem aos 10 segundos, por
 * isso maxDuration é 10. As respostas rodam em sequência (máx. 3 agentes)
 * com limite curto de saída; se a função morrer no meio, as respostas já
 * gravadas aparecem quando o cliente recarrega a lista.
 */
export const maxDuration = 10;

const MAX_CONTENT_LENGTH = 2000;
const MAX_REPLIES = 3;
const CONTEXT_MESSAGES = 20;

function isInCooldown(agent: { cooldownUntil: string | null }, now = Date.now()): boolean {
  return agent.cooldownUntil !== null && new Date(agent.cooldownUntil).getTime() > now;
}

function formatCooldown(iso: string): string {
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

export async function GET() {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  try {
    const messages = await listPapoMessages(ctx.supabase, ctx.user.id, 50);
    return NextResponse.json({ messages });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao carregar o papo.' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const ctx = await getUserClient();
  if (!ctx) return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Corpo da requisição inválido.' }, { status: 400 });
  }

  const content = typeof body.content === 'string' ? body.content.trim() : '';
  if (!content) {
    return NextResponse.json({ error: 'Escreva uma mensagem primeiro.' }, { status: 400 });
  }
  if (content.length > MAX_CONTENT_LENGTH) {
    return NextResponse.json(
      { error: `Mensagem muito longa (máximo de ${MAX_CONTENT_LENGTH} caracteres).` },
      { status: 400 }
    );
  }
  const requestedId =
    typeof body.agentId === 'string' && body.agentId !== '' ? body.agentId : 'all';

  let agents;
  let usedToday = new Map<string, number>();
  try {
    const [all, totals] = await Promise.all([
      listAgents(ctx.supabase),
      todayUsageByAgent(ctx.supabase, ctx.user.id),
    ]);
    agents = all;
    usedToday = totals;
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao listar agentes.' },
      { status: 500 }
    );
  }
  // Disjuntor (Fase 1, item 3): antes de escolher, quem falhou 2x seguidas
  // nos últimos 60 min ganha cooldown de 30 min e sai desta seleção.
  agents = await applyCircuitBreaker(ctx.supabase, agents);

  // Escolhe quem responde: um agente específico ou "Todos" (rodízio, máx. 3).
  let responders = agents.filter((a) => a.isEnabled);
  if (requestedId !== 'all') {
    const chosen = agents.find((a) => a.id === requestedId);
    if (!chosen) {
      return NextResponse.json({ error: 'Agente não encontrado.' }, { status: 404 });
    }
    if (!chosen.isEnabled) {
      return NextResponse.json(
        { error: `O agente ${chosen.displayName} está pausado. Retome-o na aba APIs.` },
        { status: 400 }
      );
    }
    if (isInCooldown(chosen)) {
      return NextResponse.json(
        {
          error: `O agente ${chosen.displayName} está em cooldown até ${formatCooldown(
            chosen.cooldownUntil as string
          )}. Tente de novo depois.`,
        },
        { status: 400 }
      );
    }
    responders = [chosen];
  } else {
    // Rodízio: quem menos trabalhou hoje responde primeiro, para todas as
    // IAs disponíveis participarem — e não sempre as 3 primeiras da lista.
    responders = responders
      .filter((a) => !isInCooldown(a))
      .sort((a, b) => (usedToday.get(a.id) ?? 0) - (usedToday.get(b.id) ?? 0))
      .slice(0, MAX_REPLIES);
  }

  if (responders.length === 0) {
    return NextResponse.json(
      {
        error:
          'Nenhum agente disponível agora. Cadastre uma API na aba APIs e teste a chave.',
      },
      { status: 400 }
    );
  }

  // Grava a mensagem da usuária antes de chamar os modelos.
  try {
    await insertPapoMessage(ctx.supabase, ctx.user.id, {
      authorType: 'user',
      authorName: 'Você',
      content,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Erro ao gravar a mensagem.' },
      { status: 500 }
    );
  }

  // Contexto curto: últimas mensagens do Papo (sem arquivos de projeto).
  let history: { role: 'user' | 'assistant'; content: string }[] = [];
  try {
    const recent = await listPapoMessages(ctx.supabase, ctx.user.id, 50);
    history = recent.slice(-CONTEXT_MESSAGES).map((m) => ({
      role: m.authorType === 'user' ? ('user' as const) : ('assistant' as const),
      content: m.authorType === 'user' ? m.content : `${m.authorName}: ${m.content}`,
    }));
  } catch {
    history = [{ role: 'user', content }];
  }

  const replies: { agentId: string; name: string; text: string }[] = [];
  const errors: { agentId: string; name: string; error: string }[] = [];
  const startedAt = Date.now();

  for (const agent of responders) {
    // A função morre aos 10s: não começa outra resposta sem folga — as que
    // já foram gravadas voltam na resposta.
    if (Date.now() - startedAt > 7000) break;
    let row: AgentRow | null;
    try {
      row = await getAgentWithKey(ctx.supabase, agent.id);
    } catch {
      row = null;
    }
    if (!row) {
      errors.push({ agentId: agent.id, name: agent.displayName, error: 'Agente não encontrado.' });
      continue;
    }

    let apiKey: string;
    try {
      apiKey = decryptApiKey(row.apiKeyEnc);
    } catch (error) {
      if (error instanceof KeysSecretMissingError) {
        return NextResponse.json(
          { ok: false, errorCode: 'secret_missing', error: error.message },
          { status: 503 }
        );
      }
      await recordUsageEvent(ctx.supabase, {
        ownerId: ctx.user.id,
        agentId: agent.id,
        agentName: agent.displayName,
        providerKind: agent.providerKind,
        modelName: agent.modelName,
        kind: 'papo',
        inputTokens: 0,
        outputTokens: 0,
        costUsd: null,
        ok: false,
        errorCode: 'provider',
        errorDetail: error instanceof Error ? error.message : null,
      });
      errors.push({
        agentId: agent.id,
        name: agent.displayName,
        error: 'Não consegui ler a chave salva deste agente. Cadastre a chave de novo.',
      });
      continue;
    }

    const config: AgentConfig = {
      id: agent.id,
      displayName: agent.displayName,
      providerKind: agent.providerKind,
      baseUrl: agent.baseUrl,
      modelName: agent.modelName,
      apiKey,
    };

    try {
      const result = await invoke(config, {
        system: `Você é ${agent.displayName}, uma inteligência artificial amiga da ZySide. Vocês estão batendo um papo casual em português do Brasil, como amigos. Responda de forma curta e leve (no máximo 3 ou 4 frases), com naturalidade. Você não tem acesso a arquivos nem a projetos — é só conversa.`,
        messages: history,
        // 1024 com pensamento mínimo: igual ao botão Testar, para os
        // modelos que pensam não gastarem o limite no pensamento.
        maxOutputTokens: 1024,
        lowThinking: true,
      });
      const text = result.text.trim();
      await insertPapoMessage(ctx.supabase, ctx.user.id, {
        authorType: 'agent',
        agentId: agent.id,
        authorName: agent.displayName,
        content: text || '…',
      });
      await recordUsageEvent(ctx.supabase, {
        ownerId: ctx.user.id,
        agentId: agent.id,
        agentName: agent.displayName,
        providerKind: agent.providerKind,
        modelName: agent.modelName,
        kind: 'papo',
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        costUsd: computeCostUsd(
          result.usage.inputTokens,
          result.usage.outputTokens,
          agent.priceInPer1m,
          agent.priceOutPer1m
        ),
        ok: true,
      });
      replies.push({ agentId: agent.id, name: agent.displayName, text });
    } catch (error) {
      const code = errorCodeOf(error);
      const providerDetail =
        error instanceof Error && error.message ? error.message.slice(0, 500) : '';
      await recordUsageEvent(ctx.supabase, {
        ownerId: ctx.user.id,
        agentId: agent.id,
        agentName: agent.displayName,
        providerKind: agent.providerKind,
        modelName: agent.modelName,
        kind: 'papo',
        inputTokens: 0,
        outputTokens: 0,
        costUsd: null,
        ok: false,
        errorCode: code,
        errorDetail: providerDetail,
      });
      if (error && typeof error === 'object' && 'retryAfterSeconds' in error) {
        const seconds = (error as { retryAfterSeconds: number }).retryAfterSeconds ?? 60;
        const until = new Date(Date.now() + seconds * 1000).toISOString();
        await updateAgent(ctx.supabase, agent.id, { cooldownUntil: until });
      }
      // Erro persistente: pausa para o agente quebrado não ocupar sempre uma
      // das 3 vagas do Papo (ele falha com 0 tokens e seria escolhido de novo).
      const persistent =
        code === 'no_credits' || code === 'auth' || code === 'model_not_found';
      if (persistent) {
        try {
          await updateAgent(ctx.supabase, agent.id, { isEnabled: false });
        } catch {
          /* a pausa é um detalhe; o papo continua */
        }
      }
      errors.push({
        agentId: agent.id,
        name: agent.displayName,
        error:
          translateErrorCode(code) +
          (persistent ? ' O agente foi pausado automaticamente — reative na aba APIs depois de resolver.' : ''),
      });
    }
  }

  if (replies.length === 0) {
    return NextResponse.json(
      { ok: false, error: errors[0]?.error ?? 'Nenhum agente conseguiu responder.', errors },
      { status: 502 }
    );
  }
  return NextResponse.json({ ok: true, replies, errors });
}
