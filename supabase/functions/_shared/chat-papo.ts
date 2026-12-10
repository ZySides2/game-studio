/**
 * Acesso à tabela `chat_messages` (migração 002_v2.sql) para o Papo global.
 *
 * O Papo é global: `project_id` é sempre null e `channel` é sempre 'papo'
 * (o banco impõe isso com um check). Toda consulta usa o cliente do
 * usuário logado (RLS: cada um só vê as próprias linhas).
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

export interface ChatMessageRow {
  id: string;
  authorType: 'user' | 'agent' | 'system';
  agentId: string | null;
  authorName: string;
  content: string;
  createdAt: string;
}

interface ChatMessageDbRow {
  id: string;
  author_type: 'user' | 'agent' | 'system';
  agent_id: string | null;
  author_name: string;
  content: string;
  created_at: string;
}

function toRow(r: ChatMessageDbRow): ChatMessageRow {
  return {
    id: r.id,
    authorType: r.author_type,
    agentId: r.agent_id,
    authorName: r.author_name,
    content: r.content,
    createdAt: r.created_at,
  };
}

const COLUMNS = 'id,author_type,agent_id,author_name,content,created_at';

/** Últimas mensagens do Papo, da mais antiga para a mais recente. */
export async function listPapoMessages(
  supabase: SupabaseClient,
  ownerId: string,
  limit = 50
): Promise<ChatMessageRow[]> {
  const { data, error } = await supabase
    .from('chat_messages')
    .select(COLUMNS)
    .eq('owner_id', ownerId)
    .eq('channel', 'papo')
    .is('project_id', null)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  // Mensagens de agentes removidos (agent_id vira null ao apagar) não
  // aparecem: nem no histórico, nem no contexto do Papo.
  return ((data ?? []) as ChatMessageDbRow[])
    .map(toRow)
    .filter((m) => m.authorType !== 'agent' || m.agentId !== null)
    .reverse();
}

export interface InsertChatMessageInput {
  authorType: 'user' | 'agent' | 'system';
  agentId?: string | null;
  authorName: string;
  content: string;
}

/** Grava uma mensagem no Papo. Devolve a linha criada. */
export async function insertPapoMessage(
  supabase: SupabaseClient,
  ownerId: string,
  input: InsertChatMessageInput
): Promise<ChatMessageRow> {
  const { data, error } = await supabase
    .from('chat_messages')
    .insert({
      owner_id: ownerId,
      project_id: null,
      channel: 'papo',
      author_type: input.authorType,
      agent_id: input.agentId ?? null,
      author_name: input.authorName,
      content: input.content,
    })
    .select(COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return toRow(data as ChatMessageDbRow);
}
