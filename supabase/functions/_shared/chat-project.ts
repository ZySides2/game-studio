/**
 * Acesso à tabela `chat_messages` para os canais por jogo (Fase 4):
 * `pedidos` (usuária + resumos do planejador) e `equipe` (só leitura,
 * mensagens do sistema/agentes com etiquetas em `meta.tag`).
 *
 * Toda consulta usa o cliente do usuário logado (RLS). Mensagens de
 * agentes removidos (agent_id null) não aparecem — igual ao Papo.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

export type ProjectChannel = 'pedidos' | 'equipe';

export type EquipeTag =
  | 'assumiu'
  | 'bastao'
  | 'risco'
  | 'teste_falhou'
  | 'concluida'
  | 'planejamento'
  | 'estrategia'
  | 'revisao'
  | 'sistema';

export interface ProjectMessageRow {
  id: string;
  authorType: 'user' | 'agent' | 'system';
  agentId: string | null;
  authorName: string;
  content: string;
  meta: Record<string, unknown>;
  providerKind: string | null;
  createdAt: string;
}

interface ProjectMessageDbRow {
  id: string;
  author_type: 'user' | 'agent' | 'system';
  agent_id: string | null;
  author_name: string;
  content: string;
  meta: Record<string, unknown> | null;
  created_at: string;
}

const COLUMNS = 'id,author_type,agent_id,author_name,content,meta,created_at';

function toRow(r: ProjectMessageDbRow, providerByAgent: Map<string, string>): ProjectMessageRow {
  return {
    id: r.id,
    authorType: r.author_type,
    agentId: r.agent_id,
    authorName: r.author_name,
    content: r.content,
    meta: r.meta ?? {},
    providerKind: r.agent_id ? (providerByAgent.get(r.agent_id) ?? null) : null,
    createdAt: r.created_at,
  };
}

/** Últimas mensagens de um canal do jogo, da mais antiga para a mais recente. */
export async function listProjectMessages(
  supabase: SupabaseClient,
  ownerId: string,
  projectId: string,
  channel: ProjectChannel,
  limit = 100,
  providerByAgent: Map<string, string> = new Map()
): Promise<ProjectMessageRow[]> {
  const { data, error } = await supabase
    .from('chat_messages')
    .select(COLUMNS)
    .eq('owner_id', ownerId)
    .eq('project_id', projectId)
    .eq('channel', channel)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return ((data ?? []) as ProjectMessageDbRow[])
    .map((r) => toRow(r, providerByAgent))
    .filter((m) => m.authorType !== 'agent' || m.agentId !== null)
    .reverse();
}

export interface InsertProjectMessageInput {
  authorType: 'user' | 'agent' | 'system';
  agentId?: string | null;
  authorName: string;
  content: string;
  meta?: Record<string, unknown>;
}

/** Grava uma mensagem num canal do jogo. Devolve a linha criada. */
export async function insertProjectMessage(
  supabase: SupabaseClient,
  ownerId: string,
  projectId: string,
  channel: ProjectChannel,
  input: InsertProjectMessageInput
): Promise<ProjectMessageRow> {
  const { data, error } = await supabase
    .from('chat_messages')
    .insert({
      owner_id: ownerId,
      project_id: projectId,
      channel,
      author_type: input.authorType,
      agent_id: input.agentId ?? null,
      author_name: input.authorName,
      content: input.content,
      meta: input.meta ?? {},
    })
    .select(COLUMNS)
    .single();
  if (error) throw new Error(error.message);
  return toRow(data as ProjectMessageDbRow, new Map());
}
