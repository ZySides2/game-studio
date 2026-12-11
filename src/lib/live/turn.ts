/**
 * Turno live da Fase 4 (briefing, seção 8.2).
 *
 * Usa SEMPRE os agentes de `ai_agents` (nunca chaves de variáveis de
 * ambiente, nunca os agentes do estado do projeto). Escolhe a tarefa
 * elegível e o agente (menor % do orçamento do dia, desempate por quem
 * trabalhou há mais tempo), chama o modelo exigindo JSON com checkpoint
 * v2 + EDITS por anchor (formato v3, 11/12/2026 — nunca arquivos
 * inteiros) + entradas do índice de arquivos, valida por schema,
 * aplica os edits, sincroniza o índice (project_file_index), grava
 * checkpoint e eventos, e deixa a tarefa em `validating` para o
 * harness do navegador aprovar.
 *
 * 429 grava `cooldown_until` e passa o bastão; outra falha do provedor
 * ou resposta inválida também passa o bastão quando há sucessor.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { selectNextAvailableAgent, type AgentContext } from '@/lib/state-machine/task-state-machine';
import {
  applyCircuitBreaker,
  attachTodayUsage,
  computeCostUsd,
  getAgentWithKey,
  recordUsageEvent,
  updateAgent,
  type AgentRow,
  type AgentWithUsage,
} from '@/lib/agents/store';
import { decryptApiKey, KeysSecretMissingError } from '@/lib/crypto/keys';
import {
  errorCodeOf,
  invoke,
  translateErrorCode,
  RateLimitError,
  type AgentConfig,
} from '@/lib/providers/adapters';
import type {
  AgentInfo,
  CheckpointRecord,
  FileIndexEntry,
  ProjectTask,
  ProviderLimit,
  StudioProjectState,
} from '@/lib/types';
import type { EquipeTag } from '@/lib/chat/project';
import { extractJson } from '@/lib/live/planner';
import { formatAssetSize, type AssetSummary } from '@/lib/assets/types';
import {
  classifyProviderErrorCode,
  designateQualityNext,
} from '@/lib/live/failure-class';
import {
  selectQualitySuccessor,
  type CapacityEntry,
} from '@/lib/live/capacity-rank';

export interface EquipeOut {
  agentId: string | null;
  authorName: string;
  content: string;
  tag: EquipeTag;
}

export interface LiveTurnResult {
  state: StudioProjectState;
  message: string;
  equipe: EquipeOut[];
  pedidos: string | null;
  /** Falha transitória do provedor: o cliente pode tentar de novo sozinho após retryAfterSeconds. */
  retryable?: { retryAfterSeconds: number } | null;
  /** Resposta inválida com sucessor designado: o laço pode continuar sozinho (F7) — o próximo agente assume sem toque manual. */
  continueWithSuccessor?: boolean;
  /** Retry de qualidade (Fase 1, item 1): o MESMO agente tenta de novo com o erro exato — o cliente mostra isso no banner em vez de "o próximo agente assume". */
  qualityRetry?: boolean;
}

/**
 * Teto de saída do turno (8192 desde 11/12/2026; era 16384, antes 6144).
 * O teto cobre raciocínio + JSON juntos: os modelos Groq gpt-oss pensam
 * antes de responder e o pensamento conta nos tokens de saída. Com 6144,
 * o jogo cresceu até o JSON (arquivos inteiros + checkpoint) não caber
 * mais; com 16384, a requisição estourou o TPM gratuito da Groq (8 mil/min
 * — HTTP 413 com 8172 tokens pedidos). A saída do redesenho por patches
 * (11/12/2026) é outra: o modelo devolve só as MUDANÇAS (edits por
 * anchor), então a resposta escala com a mudança, não com o jogo — 8192
 * dá folga para pensar + checkpoint + edits e mantém o pedido dentro do
 * TPM. Se voltar a falhar por teto, o próximo passo é reasoning_effort
 * 'low' no adapter (ver docs/05).
 */
const MAX_TURN_OUTPUT_TOKENS = 8192;
/** Orçamento total de caracteres de arquivos no prompt do turno. */
const MAX_PROMPT_FILES_CHARS = 12000;
/** Teto de caracteres por arquivo relevante incluído no prompt. */
const MAX_RELEVANT_FILE_CHARS = 8000;
/** Máximo de edits por turno (a resposta depende da mudança, não do jogo). */
const MAX_EDITS = 8;
/** Teto de caracteres por texto de edit (anchor, replacement ou content). */
const MAX_EDIT_TEXT_CHARS = 8000;
/** Teto da soma dos textos de todos os edits do turno. */
const MAX_EDIT_TEXT_TOTAL = 20000;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown, max = 10000): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max;
}

/** Contextos do state machine a partir dos agentes reais + uso de hoje. */
export function buildLiveAgentContexts(
  agents: AgentWithUsage[],
  lastDispatchedById: Map<string, string | null>
): AgentContext[] {
  const now = new Date();
  return agents
    .filter((a) => a.isEnabled)
    .map((a) => {
      const status =
        a.status === 'warning'
          ? 'warning_85'
          : a.status === 'exhausted'
            ? 'budget_exhausted'
            : a.status === 'cooldown'
              ? 'rate_limited_429'
              : 'available';
      const last = lastDispatchedById.get(a.id);
      return {
        id: a.id,
        isEnabled: a.isEnabled,
        // Capacidades são dicas, não papéis fixos: sem nenhuma marcada,
        // o agente vale como generalista (não fica travado fora da rotação).
        capabilities:
          a.capabilities.length > 0 ? a.capabilities : ['code', 'planning', 'chat'],
        status,
        tokensUsed: a.usedTodayTokens,
        reservedTokens: 0,
        dailyLimit: a.dailyTokenLimit,
        cooldownUntil: a.cooldownUntil ? new Date(a.cooldownUntil) : null,
        lastDispatchedAt: last ? new Date(last) : null,
      } satisfies AgentContext;
    });
}

/**
 * Sincroniza `state.agents` com os agentes reais (a faixa de agentes da
 * tela passa a mostrar os agentes de `ai_agents` com o uso real de hoje).
 * Preserva último despacho e custo acumulado quando o id já existia.
 */
export function syncStateAgents(
  state: StudioProjectState,
  agents: AgentWithUsage[],
  extraTokensById: Map<string, number> = new Map(),
  extraCostById: Map<string, number> = new Map(),
  cooldownById: Map<string, string> = new Map(),
  now = new Date()
): AgentInfo[] {
  const prev = new Map(state.agents.map((a) => [a.id, a]));
  return agents
    .filter((a) => a.isEnabled)
    .map((a) => {
      const old = prev.get(a.id);
      const cooldown = cooldownById.get(a.id) ?? a.cooldownUntil;
      const status =
        a.status === 'warning'
          ? 'warning_85'
          : a.status === 'exhausted'
            ? 'budget_exhausted'
            : cooldown && new Date(cooldown).getTime() > now.getTime()
              ? 'rate_limited_429'
              : 'available';
      return {
        id: a.id,
        displayName: a.displayName,
        provider: a.providerKind,
        modelName: a.modelName,
        capabilities: a.capabilities,
        isEnabled: a.isEnabled,
        status,
        dailyLimit: a.dailyTokenLimit,
        tokensUsed: a.usedTodayTokens + (extraTokensById.get(a.id) ?? 0),
        reservedTokens: 0,
        costUsedUsd: Number(
          ((old?.costUsedUsd ?? 0) + (extraCostById.get(a.id) ?? 0)).toFixed(6)
        ),
        cooldownUntil: cooldown,
        lastDispatchedAt: old?.lastDispatchedAt ?? null,
      } satisfies AgentInfo;
    });
}

function findNextTask(state: StudioProjectState): ProjectTask | null {
  return (
    state.tasks.find((t) => {
      if (t.status !== 'pending' && t.status !== 'assigned') return false;
      return t.dependsOn.every(
        (depId) => state.tasks.find((d) => d.id === depId)?.status === 'completed'
      );
    }) ?? null
  );
}

/**
 * Erro exato do último teste reprovado da tarefa (segunda rodada, F1):
 * o checkpoint mais recente com test_result executado e reprovado traz
 * os logs do harness — ex.: "Uncaught TypeError: Cannot set properties
 * of undefined (setting 'particles')". Sem ele, o modelo só via
 * "Última falha: game_runtime" e não sabia O QUE corrigir — e fugia
 * para o "sem mudança" (a tarefa 13 pausou em 3/3 assim, 00:32–00:34).
 * Puro — testável.
 */
export function lastFailureDetail(
  state: StudioProjectState,
  task: ProjectTask
): string | null {
  const failed = state.checkpoints.find(
    (c) =>
      c.taskId === task.id &&
      c.payload.test_result.executed === true &&
      c.payload.test_result.passed === false
  );
  if (!failed) return null;
  const tr = failed.payload.test_result;
  const logs = Array.isArray(tr.logs) ? tr.logs : [];
  const isErrorLine = (l: string) =>
    /uncaught|typeerror|referenceerror|syntaxerror|rangeerror|veto|error/i.test(l);
  const picked = logs.filter(isErrorLine).slice(0, 3);
  const shown = picked.length > 0 ? picked : logs.slice(0, 2);
  if (shown.length === 0) return null;
  const detail = shown.join(' | ').slice(0, 600);
  return `${tr.failure_source}: ${detail}`;
}

function predecessorNote(state: StudioProjectState, task: ProjectTask): string {
  const cps = state.checkpoints.filter((c) => c.taskId === task.id);
  const last = cps[0] ?? state.checkpoints[0];
  if (!last) return '(primeira tentativa: não há nota de antecessor)';
  const parts = [
    `Estratégia anterior: ${last.payload.approach_strategy}`,
    `Nota do antecessor: ${last.payload.instructions_for_successor}`,
  ];
  if (last.payload.risks.length > 0) parts.push(`Riscos conhecidos: ${last.payload.risks.join('; ')}`);
  if (task.lastFailureSource !== 'none') {
    parts.push(`Última falha: ${task.lastFailureSource} (tentativa ${task.attemptCount}/${task.maxAttempts})`);
    // O erro EXATO chega ao modelo (não só a fonte): sem ele, o modelo
    // não sabe o que corrigir e declara "sem mudança" para fugir do conserto.
    const detail = lastFailureDetail(state, task);
    if (detail) parts.push(`Erro exato do último teste: ${detail}`);
  }
  return parts.join('\n');
}

/** Extrai nomes de nível superior (funções, classes, consts exportadas) de um arquivo JS para o mapa do projeto. */
function fileSymbols(content: string): string[] {
  const names = new Set<string>();
  const re = /(?:export\s+(?:default\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)|(?:^|\n)\s*(?:function|class)\s+([A-Za-z_$][\w$]*)|export\s*\{\s*([^}]+)\})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const n = m[1] ?? m[2];
    if (n) names.add(n);
    if (m[3]) {
      for (const part of m[3].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (name) names.add(name);
      }
    }
    if (names.size >= 20) break;
  }
  return [...names];
}

/**
 * Mapa compacto do projeto: path, versão, tamanho e — quando o índice
 * tem a entrada — o resumo, os símbolos e as dependências. O índice
 * (tabela project_file_index) é o mapa COMPARTILHADO: as IAs consultam
 * ele primeiro e só abrem os arquivos que precisam; a ZySide vê o mesmo
 * mapa no gerenciador de arquivos. Sem entrada no índice, cai para os
 * símbolos extraídos do conteúdo (o mapa nunca fica vazio).
 */
function buildProjectMap(
  state: StudioProjectState,
  fileIndex: Map<string, FileIndexEntry>
): string {
  return state.files
    .filter((f) => !f.isDeleted)
    .map((f) => {
      const entry = fileIndex.get(f.path);
      const symbols =
        entry && entry.symbols.length > 0
          ? entry.symbols
          : f.path.endsWith('.js')
            ? fileSymbols(f.content)
            : [];
      const sym = symbols.length > 0 ? ` — ${symbols.join(', ')}` : '';
      const summary = entry?.summary ? `: ${entry.summary}` : '';
      const deps =
        entry && entry.dependencies.length > 0
          ? ` (usa: ${entry.dependencies.join(', ')})`
          : '';
      return `- ${f.path} (v${f.currentVersion}, ${f.content.length} caracteres)${summary}${sym}${deps}`;
    })
    .join('\n');
}

/** Dependências de um arquivo JS: os módulos relativos que ele importa. */
export function fileDependencies(content: string, filePath: string): string[] {
  const dir = filePath.includes('/') ? filePath.slice(0, filePath.lastIndexOf('/')) : '';
  const out: string[] = [];
  const re = /(?:from\s+['"]([^'"]+)['"]|import\s+['"]([^'"]+)['"])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const spec = m[1] ?? m[2] ?? '';
    if (!spec.startsWith('.')) continue;
    const parts = (dir ? `${dir}/${spec}` : spec).split('/');
    const resolved: string[] = [];
    for (const part of parts) {
      if (part === '.' || part === '') continue;
      if (part === '..') resolved.pop();
      else resolved.push(part);
    }
    const joined = resolved.join('/');
    if (joined && !out.includes(joined)) out.push(joined);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Entrada de índice gerada pelo servidor quando o modelo não descreveu o
 * arquivo que mudou (rede de segurança — o índice nunca fica desatualizado:
 * todo arquivo do jogo tem entrada, nem que seja automática). O resumo
 * automático diz que é automático para ninguém confundir com descrição
 * da IA.
 */
export function autoIndexEntry(path: string, content: string): FileIndexEntry {
  return {
    path,
    summary: '(resumo automático — a IA não descreveu este arquivo neste turno)',
    symbols: path.endsWith('.js') ? fileSymbols(content) : [],
    dependencies: path.endsWith('.js') ? fileDependencies(content, path) : [],
  };
}

/**
 * Lê o índice de arquivos do jogo (tabela project_file_index). Defensivo:
 * qualquer erro (tabela ainda sem migração, RLS, rede) devolve o mapa
 * vazio e o turno segue com o mapa gerado do conteúdo — o turno nunca
 * quebra por causa do índice.
 */
async function loadFileIndex(
  supabase: SupabaseClient,
  projectId: string
): Promise<Map<string, FileIndexEntry>> {
  const out = new Map<string, FileIndexEntry>();
  try {
    const { data, error } = await supabase
      .from('project_file_index')
      .select('path,summary,symbols,dependencies')
      .eq('project_id', projectId);
    if (error || !Array.isArray(data)) return out;
    for (const row of data as Array<Record<string, unknown>>) {
      if (typeof row.path !== 'string' || !row.path) continue;
      out.set(row.path, {
        path: row.path,
        summary: typeof row.summary === 'string' ? row.summary : '',
        symbols: Array.isArray(row.symbols)
          ? row.symbols.filter((x): x is string => typeof x === 'string')
          : [],
        dependencies: Array.isArray(row.dependencies)
          ? row.dependencies.filter((x): x is string => typeof x === 'string')
          : [],
      });
    }
  } catch {
    /* índice indisponível: o mapa gerado do conteúdo cobre */
  }
  return out;
}

/**
 * Sincroniza a tabela project_file_index com os arquivos após o turno:
 * upsert das entradas dos arquivos mudados (as do modelo, ou as
 * automáticas quando ele não descreveu) + upsert das entradas que
 * faltavam para arquivos que já existiam (auto-cura: o índice cobre
 * todo arquivo do jogo depois de qualquer turno) + delete das linhas
 * dos arquivos apagados. Lança se a escrita falhar — o turno falha
 * junto (sem salvar o estado e sem queimar tentativa): um índice
 * desatualizado faria as IAs procurarem no lugar errado.
 */
async function syncFileIndex(
  supabase: SupabaseClient,
  ownerId: string,
  projectId: string,
  indexBefore: Map<string, FileIndexEntry>,
  finalFiles: Array<{ path: string; content: string; isDeleted: boolean }>,
  modelEntries: FileIndexEntry[]
): Promise<void> {
  const modelByPath = new Map(modelEntries.map((e) => [e.path, e]));
  const desired: FileIndexEntry[] = [];
  for (const f of finalFiles) {
    if (f.isDeleted) continue;
    const entry =
      modelByPath.get(f.path) ?? indexBefore.get(f.path) ?? autoIndexEntry(f.path, f.content);
    desired.push(entry);
  }
  const same = (a: FileIndexEntry, b: FileIndexEntry): boolean =>
    a.summary === b.summary &&
    a.symbols.join('|') === b.symbols.join('|') &&
    a.dependencies.join('|') === b.dependencies.join('|');
  const toUpsert = desired.filter((e) => {
    const before = indexBefore.get(e.path);
    return !before || !same(before, e);
  });
  if (toUpsert.length > 0) {
    const { error } = await supabase.from('project_file_index').upsert(
      toUpsert.map((e) => ({
        owner_id: ownerId,
        project_id: projectId,
        path: e.path,
        summary: e.summary,
        symbols: e.symbols,
        dependencies: e.dependencies,
        updated_at: new Date().toISOString(),
      })),
      { onConflict: 'project_id,path' }
    );
    if (error) throw new Error(`Não consegui atualizar o índice de arquivos: ${error.message}`);
  }
  const deletedPaths = finalFiles.filter((f) => f.isDeleted).map((f) => f.path);
  if (deletedPaths.length > 0) {
    const { error } = await supabase
      .from('project_file_index')
      .delete()
      .eq('project_id', projectId)
      .in('path', deletedPaths);
    if (error) throw new Error(`Não consegui atualizar o índice de arquivos: ${error.message}`);
  }
}

/**
 * Limites reais, não números fictícios (Parte E, 11/12/2026): o "limite
 * diário" do /apis é digitado à mão e não reflete o muro do provedor —
 * ninguém sabia o TPM de verdade até bater no 413 da tarefa 14. A
 * tabela provider_limits guarda só valores VERIFICADOS (doc oficial ou
 * erro real); NULL = desconhecido, nunca inventado.
 */

/** Extrai limites do texto de erro do provedor (ex.: "TPM: Limit 8000"). Puro — testável. */
export function parseLimitFromError(message: string): { tpmLimit?: number; rpmLimit?: number } {
  const out: { tpmLimit?: number; rpmLimit?: number } = {};
  const tpmPatterns = [
    /TPM[^0-9]{0,10}Limit[^0-9]{0,5}(\d+)/i,
    /Limit[^0-9]{0,20}(\d+)[^0-9]{0,40}tokens per minute/i,
  ];
  for (const re of tpmPatterns) {
    const m = message.match(re);
    if (m) {
      const v = Number.parseInt(m[1]!, 10);
      if (Number.isFinite(v) && v >= 100 && v <= 10000000) out.tpmLimit = v;
      break;
    }
  }
  const rpmPatterns = [
    /RPM[^0-9]{0,10}Limit[^0-9]{0,5}(\d+)/i,
    /Limit[^0-9]{0,20}(\d+)[^0-9]{0,40}requests per minute/i,
  ];
  for (const re of rpmPatterns) {
    const m = message.match(re);
    if (m) {
      const v = Number.parseInt(m[1]!, 10);
      if (Number.isFinite(v) && v >= 1 && v <= 100000) out.rpmLimit = v;
      break;
    }
  }
  return out;
}

function toProviderLimit(row: Record<string, unknown>): ProviderLimit {
  const num = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) ? v : null;
  return {
    providerKind: typeof row.provider_kind === 'string' ? row.provider_kind : '',
    modelName: typeof row.model_name === 'string' ? row.model_name : '',
    baseUrl: typeof row.base_url === 'string' ? row.base_url : '',
    contextWindowTokens: num(row.context_window_tokens),
    maxOutputTokens: num(row.max_output_tokens),
    tpmLimit: num(row.tpm_limit),
    rpmLimit: num(row.rpm_limit),
    rpdLimit: num(row.rpd_limit),
    tpdLimit: num(row.tpd_limit),
    source: row.source === 'learned' ? 'learned' : 'documented',
    sourceDetail: typeof row.source_detail === 'string' ? row.source_detail : null,
    learnedAt: typeof row.learned_at === 'string' ? row.learned_at : null,
  };
}

/**
 * Limite conhecido do modelo (tabela provider_limits): casa exata por
 * (provider, modelo, baseUrl) e, sem ela, a genérica (baseUrl ''). Sem
 * linha ou sem tabela, devolve null — o turno segue com os tetos padrão.
 */
export async function loadProviderLimit(
  supabase: SupabaseClient,
  providerKind: string,
  modelName: string,
  baseUrl: string | null
): Promise<ProviderLimit | null> {
  try {
    const { data, error } = await supabase
      .from('provider_limits')
      .select('*')
      .eq('provider_kind', providerKind)
      .eq('model_name', modelName);
    if (error || !Array.isArray(data)) return null;
    const rows = (data as Array<Record<string, unknown>>).map(toProviderLimit);
    const base = baseUrl ?? '';
    return (
      rows.find((r) => r.baseUrl === base) ??
      rows.find((r) => r.baseUrl === '') ??
      null
    );
  } catch {
    return null;
  }
}

/**
 * O erro vira conhecimento: quando o provedor devolve 413/429 informando
 * o limite, grava/atualiza provider_limits e o próximo turno já respeita.
 * O muro real é o MENOR valor: um limite aprendido menor que o
 * documentado (ex.: teto da conta) rebaixa o efetivo e fica registrado
 * no source_detail; um aprendido maior nunca sobe o documentado. Nunca
 * lança — o aprendizado não pode quebrar o turno.
 */
export async function learnProviderLimit(
  supabase: SupabaseClient,
  providerKind: string,
  modelName: string,
  baseUrl: string | null,
  errorMessage: string
): Promise<void> {
  const parsed = parseLimitFromError(errorMessage);
  if (parsed.tpmLimit === undefined && parsed.rpmLimit === undefined) return;
  try {
    const base = baseUrl ?? '';
    const existing = await loadProviderLimit(supabase, providerKind, modelName, base);
    const now = new Date().toISOString();
    if (!existing) {
      const { error } = await supabase.from('provider_limits').insert({
        provider_kind: providerKind,
        model_name: modelName,
        base_url: base,
        tpm_limit: parsed.tpmLimit ?? null,
        rpm_limit: parsed.rpmLimit ?? null,
        source: 'learned',
        source_detail: `Aprendido do erro do provedor em ${now.slice(0, 10)}: ${errorMessage.slice(0, 200)}`,
        learned_at: now,
      });
      if (error) throw new Error(error.message);
      return;
    }
    // Só o menor vale: o muro é o teto da conta, não o da doc.
    const nextTpm =
      parsed.tpmLimit !== undefined
        ? existing.tpmLimit !== null
          ? Math.min(existing.tpmLimit, parsed.tpmLimit)
          : parsed.tpmLimit
        : existing.tpmLimit;
    const nextRpm =
      parsed.rpmLimit !== undefined
        ? existing.rpmLimit !== null
          ? Math.min(existing.rpmLimit, parsed.rpmLimit)
          : parsed.rpmLimit
        : existing.rpmLimit;
    if (nextTpm === existing.tpmLimit && nextRpm === existing.rpmLimit) return;
    const detail =
      existing.source === 'documented'
        ? `Limite da conta menor que o documentado (doc: TPM ${existing.tpmLimit ?? '?'}, RPM ${existing.rpmLimit ?? '?'}). Aprendido do erro em ${now.slice(0, 10)}: ${errorMessage.slice(0, 160)}`
        : `Atualizado do erro do provedor em ${now.slice(0, 10)}: ${errorMessage.slice(0, 160)}`;
    const { error } = await supabase
      .from('provider_limits')
      .update({
        tpm_limit: nextTpm,
        rpm_limit: nextRpm,
        source: 'learned',
        source_detail: detail,
        learned_at: now,
        updated_at: now,
      })
      .eq('provider_kind', providerKind)
      .eq('model_name', modelName)
      .eq('base_url', existing.baseUrl);
    if (error) throw new Error(error.message);
  } catch {
    /* aprendizado é extra; nunca quebra o turno */
  }
}

/**
 * Teto de saída efetivo do turno: o pedido + o teto de saída + margem
 * cabem no TPM conhecido do modelo, para não bater no muro do provedor.
 * Sem TPM conhecido, vale o teto padrão. O piso de 2048 garante espaço
 * para o modelo pensar + responder; com um prompt gigante, o pedido
 * ainda pode estourar o TPM — aí o retry automático (Parte D) e o
 * aprendizado cobrem. Puro — testável.
 */
export function effectiveOutputCap(promptTokens: number, limit: ProviderLimit | null): number {
  let cap = MAX_TURN_OUTPUT_TOKENS;
  if (limit?.maxOutputTokens) cap = Math.min(cap, limit.maxOutputTokens);
  if (limit?.tpmLimit) {
    const byTpm = limit.tpmLimit - promptTokens - 500;
    cap = Math.min(cap, Math.max(2048, byTpm));
  }
  return cap;
}

function selectRelevantFiles(state: StudioProjectState, task: ProjectTask): string[] {
  const wanted = new Set<string>();
  for (const key of Object.keys(task.interfaceContract)) {
    if (typeof key === 'string' && key.trim().length > 0) wanted.add(key.trim());
  }
  wanted.add('src/main.js');
  wanted.add('index.html');
  const lastCp = state.checkpoints.find((c) => c.taskId === task.id);
  if (lastCp) {
    for (const m of lastCp.payload.modified_files) wanted.add(m.path);
  }
  return [...wanted].filter((p) => {
    const f = state.files.find((x) => x.path === p);
    return !!f && !f.isDeleted;
  });
}

export function buildTurnPrompt(
  state: StudioProjectState,
  task: ProjectTask,
  opId: string,
  agentId: string,
  nextEpoch: number,
  assets: AssetSummary[] = [],
  fileIndex: Map<string, FileIndexEntry> = new Map()
): { system: string; user: string } {
  const relevantPaths = selectRelevantFiles(state, task);
  let totalChars = 0;
  const relevantText = relevantPaths
    .map((p) => {
      const f = state.files.find((x) => x.path === p)!;
      const remaining = MAX_PROMPT_FILES_CHARS - totalChars;
      if (remaining <= 0) return null;
      const cap = Math.min(MAX_RELEVANT_FILE_CHARS, remaining);
      const content =
        f.content.length > cap
          ? `${f.content.slice(0, 4000)}\n…(meio cortado — ${f.content.length - 5000} caracteres omitidos; os símbolos estão no mapa)…\n${f.content.slice(-1000)}`
          : f.content;
      totalChars += content.length;
      return `--- ${f.path} (versão atual ${f.currentVersion}) ---\n${content}`;
    })
    .filter((x): x is string => x !== null)
    .join('\n\n');
  // "Sem mudança" com falha registrada é PROIBIDO (segunda rodada, F1):
  // o jogo está quebrado e o modelo TEM que devolver edits que corrijam
  // o erro exato — sem o bloco da falha, as IAs fugiam do conserto
  // declarando "sem mudança" (tarefa 13, 00:32–00:34). Sem falha, vale a
  // regra normal (evidência por critério, formato v3).
  const hasKnownFailure = task.lastFailureSource !== 'none';
  const failureDetail = hasKnownFailure ? lastFailureDetail(state, task) : null;
  const noChangeBlock = hasKnownFailure
    ? `- FALHA CONHECIDA — VOCÊ TEM QUE CONSERTAR: o último teste do jogo reprovou (${task.lastFailureSource}, tentativa ${task.attemptCount}/${task.maxAttempts})${failureDetail ? ` — erro exato: ${failureDetail}` : ''}. O jogo está QUEBRADO neste momento: "sem mudança" NÃO é aceito enquanto houver falha registrada — o validador rejeita. Devolva EDITS que corrijam o erro acima (o próximo teste no navegador vai confirmar o conserto). Se o erro for em outro arquivo, corrija lá — o mapa do projeto diz onde fica cada coisa.`
    : `- Sem mudança: só vale quando os arquivos atuais JÁ cumprem todos os critérios e não há nada para mudar. Nesse caso devolva edits: [] E, em no_change_evidence, UMA entrada por critério de aceitação: {"criterion": "<copie o critério>", "file": "<arquivo que o cumpre>", "evidence": "<trecho EXATO e curto desse arquivo que prova o critério>"}. Sem evidência por critério, o turno é rejeitado. Nunca declare "sem mudança" se algum critério não está implementado — o próximo agente vai fazer o trabalho de verdade.`;
  // Retry de qualidade (Fase 1, item 1): esta tentativa É o retry — o
  // mesmo agente já falhou aqui e volta com o erro exato e o resumo do
  // que ele mesmo tentou. Só vale para o próprio agente (agentId é o
  // designado da tarefa): um sucessor não é "você mesmo". Sem o bloco,
  // o modelo repetia a mesma resposta e falhava igual.
  const qualityRetryBlock =
    task.qualityRetryUsed === true &&
    task.lastQualityError &&
    agentId === task.assignedAgentId
      ? `- RETRY DE QUALIDADE — VOCÊ MESMO: na tentativa anterior, você devolveu o código e ele foi rejeitado com o erro exato: ${task.lastQualityError}. Corrija exatamente isso agora — não repita a mesma resposta e não declare "sem mudança".`
      : '';
  const system = `Você é um agente de desenvolvimento de jogos HTML5 em uma equipe multi-IA. Escreva código real e jogável, sem placeholders. Regras duras: responda APENAS com JSON válido no formato {"checkpoint": {...}, "edits": [...]}; ES Modules nativos, sem bundler; index.html com canvas #game 800x500 e <script type="module" src="./src/main.js">; exponha o estado em window.__GAME_DEBUG__; zero erros de runtime.
Os arquivos NÃO vão inteiros — você devolve EDITS (só o que muda), um por mudança:
- create: {"path": "src/novo.js", "action": "create", "content": "<conteúdo COMPLETO do arquivo novo>"}.
- update: {"path": "src/main.js", "action": "update", "anchor": "<trecho EXATO do arquivo atual, copiado de 'Arquivos relevantes'>", "replacement": "<texto novo que substitui o anchor>"}.
- delete: {"path": "src/velho.js", "action": "delete"}.
O anchor precisa existir EXATAMENTE UMA VEZ no arquivo — copie-o dos trechos mostrados, com linhas de contexto ao redor para ficar único; se aparecer mais de uma vez, o edit é ignorado. Nunca devolva o arquivo inteiro: devolva só os trechos que mudam. No máximo ${MAX_EDITS} edits por turno; cada texto (anchor, replacement, content) com no máximo ${MAX_EDIT_TEXT_CHARS} caracteres.
- file_index: para cada arquivo que você criar ou alterar, inclua em file_index (dentro do checkpoint) uma entrada {"path": "src/novo.js", "summary": "1 frase EM PORTUGUÊS BRASILEIRO: o que o arquivo faz", "symbols": ["ParticleSystem"], "dependencies": ["src/main.js"]} — o índice é o mapa que as outras IAs consultam antes de abrir qualquer arquivo; sem ele, elas procuram no lugar errado. Os resumos são sempre em português brasileiro — nunca em inglês. Arquivos que você não tocou não precisam de entrada (o índice deles já existe).
Dentro de content, replacement e anchor, as quebras de linha são escritas como \\n (barra + n) no JSON — nunca escreva \\\\n (barra + barra + n), senão o arquivo chega com os caracteres literais e quebra. Use exatamente os nomes path, action, anchor, replacement, content — não use filename, code ou contents.
O checkpoint segue o schema v2 e TODOS os campos abaixo são obrigatórios — não omita nenhum:
- operation_id, task_id, agent_id, lease_epoch: copie exatamente os valores informados abaixo.
- status: um destes — in_progress, ready_for_validation, handoff_limit, handoff_429, completed, failed. Use ready_for_validation quando a tarefa estiver pronta para testar.
- approach_strategy: 1 a 2 frases curtas dizendo O QUE você vai fazer neste turno. Exemplo: "Criar index.html com canvas 800x500 e src/main.js com o loop de desenho e o jogador controlado pelas setas."
- completed: array de strings com o que foi feito neste turno. Exemplo: ["criei index.html", "criei src/main.js com o loop"].
- remaining: array de strings com o que ainda falta. Pode ser [] se nada faltar.
- modified_files: um item por arquivo mudado: {"path": "src/main.js", "action": "update", "from_version": 10, "to_version": 11, "summary": "integra o ParticleSystem no loop"}. from_version é a versão atual do arquivo (0 para criar) e to_version = from_version + 1.
- current_state: objeto {"is_runnable": true, "exposed_debug_globals": ["window.__GAME_DEBUG__"], "active_contracts": {...}}.
- test_result: objeto com o resultado do seu teste; pode ser {} se você ainda não testou (o teste real roda no navegador depois).
- risks: array com no máximo 3 strings (pode ser []).
- instructions_for_successor: no mínimo 15 caracteres, concreta (módulo, função, contrato). Exemplo: "Se o loop travar, revise o requestAnimationFrame em src/main.js mantendo o canvas #game 800x500."
${noChangeBlock}${qualityRetryBlock ? `\n${qualityRetryBlock}` : ''}
- Assets enviados pela usuária: os arquivos listados abaixo em "Assets disponíveis" já existem no projeto, sob assets/. Para usar uma imagem no jogo, carregue com __assetUrl('assets/nome.png') ou referencie o caminho literal 'assets/nome.png' no código/HTML; nunca invente um caminho de asset que não esteja na lista. Carregue imagens com crossOrigin='anonymous'. PDFs são só referência (contexto) — não tente carregar no canvas.`;
  const user = [
    `operation_id: ${opId}`,
    `task_id: ${task.id}`,
    `agent_id: ${agentId}`,
    `lease_epoch: ${nextEpoch}`,
    ``,
    `Tarefa: ${task.title}`,
    `Descrição: ${task.description}`,
    `Contrato: ${JSON.stringify(task.interfaceContract)}`,
    `Critérios de aceitação: ${task.acceptanceCriteria.join(' | ')}`,
    `Tentativa ${task.attemptCount + 1} de ${task.maxAttempts}${task.requireStrategyChange ? ' — MUDE A ABORDAGEM: a anterior falhou duas vezes' : ''}`,
    ``,
    `Invariantes (não quebrar): ${state.invariants.join('; ')}`,
    ``,
    `Nota do antecessor:\n${predecessorNote(state, task)}`,
    ``,
    `Mapa do projeto (todos os arquivos — use-o para saber o que existe; o conteúdo completo só vem abaixo, dos relevantes):\n${buildProjectMap(state, fileIndex) || '(nenhum arquivo ainda)'}`,
    ``,
    `Arquivos relevantes (conteúdo completo — edite SÓ por anchor nestes; os demais arquivos você conhece pelo mapa e só pode criar por create):\n${relevantText || '(nenhum arquivo ainda — crie index.html e src/main.js)'}`,
    ``,
    `Assets disponíveis:\n${assets.length > 0 ? assets.map((a) => `- ${a.path} (${a.mimeType}, ${formatAssetSize(a.sizeBytes)})`).join('\n') : '(nenhum asset enviado — se precisar de uma imagem para o jogo, peça à usuária na Equipe)'}`,
  ].join('\n');
  return { system, user };
}

const CHECKPOINT_STATUSES = [
  'in_progress',
  'ready_for_validation',
  'handoff_limit',
  'handoff_429',
  'completed',
  'failed',
];
/**
 * O status do modelo é só informativo: o payload salvo é sempre
 * 'ready_for_validation' (o harness só roda com esse status), então
 * sinônimos e valores desconhecidos não rejeitam o turno.
 */

const TURN_JSON_SCHEMA = {
  type: 'object',
  properties: {
    checkpoint: {
      type: 'object',
      properties: {
        operation_id: { type: 'string' },
        task_id: { type: 'string' },
        agent_id: { type: 'string' },
        lease_epoch: { type: 'integer' },
        status: { type: 'string', enum: CHECKPOINT_STATUSES },
        approach_strategy: { type: 'string' },
        completed: { type: 'array', items: { type: 'string' } },
        remaining: { type: 'array', items: { type: 'string' } },
        modified_files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              action: { type: 'string' },
              from_version: { type: 'integer' },
              to_version: { type: 'integer' },
              summary: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['path', 'action', 'from_version', 'to_version'],
          },
        },
        current_state: { type: 'object' },
        test_result: { type: 'object' },
        risks: { type: 'array', items: { type: 'string' } },
        instructions_for_successor: { type: 'string' },
        no_change_evidence: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              criterion: { type: 'string' },
              file: { type: 'string' },
              evidence: { type: 'string' },
            },
            required: ['criterion', 'file', 'evidence'],
          },
        },
        file_index: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              summary: { type: 'string' },
              symbols: { type: 'array', items: { type: 'string' } },
              dependencies: { type: 'array', items: { type: 'string' } },
            },
            required: ['path', 'summary'],
          },
        },
      },
      required: [
        'operation_id',
        'task_id',
        'agent_id',
        'lease_epoch',
        'status',
        'approach_strategy',
        'completed',
        'remaining',
        'modified_files',
        'current_state',
        'test_result',
        'risks',
        'instructions_for_successor',
      ],
    },
    edits: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          action: { type: 'string' },
          anchor: { type: 'string' },
          replacement: { type: 'string' },
          content: { type: 'string' },
          summary: { type: 'string' },
        },
        required: ['path', 'action'],
      },
    },
  },
  required: ['checkpoint', 'edits'],
};

interface ValidatedCheckpoint {
  payload: CheckpointRecord['payload'];
  files: { path: string; action: 'create' | 'update' | 'delete'; content: string }[];
  /** Turno sem alteração: o modelo confirmou que os arquivos atuais já cumprem a tarefa. */
  noChange?: boolean;
  /** Entradas do índice resolvidas para os arquivos mudados (modelo + auto-geradas). */
  fileIndex: FileIndexEntry[];
}

const FAILURE_SOURCES = ['none', 'game_runtime', 'game_assertion', 'harness_error'] as const;

export function validateCheckpoint(
  raw: unknown,
  task: ProjectTask,
  opId: string,
  agentId: string,
  nextEpoch: number,
  state: StudioProjectState
): { ok: true; value: ValidatedCheckpoint } | { ok: false; error: string } {
  if (!isRecord(raw) || !isRecord(raw.checkpoint)) {
    return { ok: false, error: 'A resposta não veio no formato {"checkpoint": ..., "files": [...]}.' };
  }
  const cp = raw.checkpoint;
  const fail = (msg: string): { ok: false; error: string } => ({ ok: false, error: msg });
  if (cp.operation_id !== opId) return fail('operation_id não confere com o turno.');
  if (cp.task_id !== task.id) return fail('task_id não confere com a tarefa do turno.');
  if (cp.agent_id !== agentId) return fail('agent_id não confere com o agente do turno.');
  if (cp.lease_epoch !== nextEpoch) return fail('lease_epoch não confere com o turno.');
  // status do modelo ignorado: o payload salvo é sempre
  // 'ready_for_validation' (o harness exige esse valor).
  // Modelos menores às vezes omitem campos frouxos do checkpoint (ex.:
  // approach_strategy vazia) — o mesmo problema que o validatePlan já
  // resolve normalizando em vez de rejeitar. Normaliza o recuperável;
  // só o irrecuperável rejeita (ids/epoch errados, modified_files vazio,
  // from_version divergente).
  const approachStrategy = isNonEmptyString(cp.approach_strategy, 1000)
    ? (cp.approach_strategy as string).trim()
    : isNonEmptyString(task.description, 1000)
      ? (task.description as string).trim()
      : task.title;
  const completed = (Array.isArray(cp.completed) ? cp.completed : []).filter(
    (c): c is string => typeof c === 'string'
  );
  const remaining = (Array.isArray(cp.remaining) ? cp.remaining : []).filter(
    (c): c is string => typeof c === 'string'
  );
  const risks = (Array.isArray(cp.risks) ? cp.risks : [])
    .filter((r): r is string => typeof r === 'string')
    .slice(0, 3);
  const currentState = isRecord(cp.current_state) ? cp.current_state : {};
  const isRunnable =
    typeof currentState.is_runnable === 'boolean' ? currentState.is_runnable : false;
  let instructionsForSuccessor = isNonEmptyString(cp.instructions_for_successor, 2000)
    ? (cp.instructions_for_successor as string).trim()
    : '';
  if (instructionsForSuccessor.length < 15) {
    instructionsForSuccessor = `Continuar a tarefa "${task.title}": ${approachStrategy}`.slice(0, 2000);
  }
  if (instructionsForSuccessor.length < 15) {
    instructionsForSuccessor = 'Continuar a tarefa seguindo o contrato e os critérios de aceitação.';
  }
  // Edits (formato v3, 11/12/2026): o modelo devolve só as MUDANÇAS por
  // anchor — nunca o arquivo inteiro. O tamanho da resposta depende da
  // mudança, não do jogo (um Metroidvania com 100 mil caracteres não
  // cabe mais num turno de arquivos inteiros: o JSON era cortado no meio
  // e o teto de saída estourava o TPM). Cada edit é aplicado em ordem
  // sobre uma cópia dos arquivos atuais; o anchor precisa existir
  // exatamente uma vez no conteúdo vigente na hora da aplicação (0 ou
  // 2+ ocorrências = edit descartado). Compat: se o modelo devolver o
  // formato antigo `files` (conteúdo completo), cada arquivo vira uma
  // substituição integral do conteúdo atual. Só rejeita quando não sobra
  // NENHUM edit válido — e, nesse caso, só aceita "sem mudança" com
  // evidência por critério (abaixo).
  const currentByPath = new Map(state.files.map((f) => [f.path, f]));
  const fileExists = (p: string): boolean => {
    const c = currentByPath.get(p);
    return !!c && !c.isDeleted;
  };
  const pickPath = (r: Record<string, unknown>): string | null => {
    for (const k of ['path', 'filename', 'filepath', 'name']) {
      const v = r[k];
      if (typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 200) return v.trim();
    }
    return null;
  };
  const pickContent = (r: Record<string, unknown>): string | null => {
    for (const k of ['content', 'code', 'contents', 'data', 'text']) {
      const v = r[k];
      if (typeof v === 'string' && v.trim().length > 0) return v;
    }
    return null;
  };
  const pickAnchor = (r: Record<string, unknown>): string | null => {
    for (const k of ['anchor', 'old_text', 'old', 'search', 'before', 'original']) {
      const v = r[k];
      if (typeof v === 'string' && v.length > 0) return v;
    }
    return null;
  };
  const pickReplacement = (r: Record<string, unknown>): string | null => {
    for (const k of ['replacement', 'new_text', 'new', 'replace', 'after', 'updated']) {
      const v = r[k];
      if (typeof v === 'string') return v;
    }
    return null;
  };
  const ACTION_ALIASES: Record<string, 'create' | 'update' | 'delete'> = {
    create: 'create',
    new: 'create',
    add: 'create',
    update: 'update',
    edit: 'update',
    modify: 'update',
    change: 'update',
    delete: 'delete',
    remove: 'delete',
    del: 'delete',
  };
  const normAction = (rawAction: unknown, path: string): 'create' | 'update' | 'delete' => {
    if (typeof rawAction === 'string') {
      const a = ACTION_ALIASES[rawAction.trim().toLowerCase()];
      if (a) return a;
    }
    return fileExists(path) ? 'update' : 'create';
  };
  // 1. conteúdo: de raw.files (array ou mapa path->conteúdo) e do content
  // embutido em modified_files (o modelo às vezes põe o código lá).
  // Escape duplicado (2026-12-10): o modelo às vezes devolve o conteúdo
  // como JSON dentro de JSON — cada quebra de linha chega como "\n" literal
  // (barra + n) em vez de quebra real, e o arquivo salvo quebra com
  // SyntaxError no harness. Se o conteúdo não tem NENHUMA quebra de linha
  // real e tem ao menos um "\n" literal, desfaz o escape em uma única
  // passagem. Uma passagem só: rodar de novo corromperia sequências
  // legítimas. Ressalva: JS minificado em uma linha só, com "\n" dentro de
  // strings, seria corrompido — aceitável porque o harness reprova o que
  // quebrar (ver docs/05).
  const ESCAPES: Record<string, string> = {
    n: '\n',
    t: '\t',
    r: '\r',
    '"': '"',
    '\\': '\\',
  };
  const unescapeDoubleEscaped = (s: string): string => {
    if (s.includes('\n') || !s.includes('\\n')) return s;
    return s.replace(/\\(n|t|r|"|\\)/g, (_, c: string) => ESCAPES[c] ?? c);
  };
  // 1. normaliza a resposta para uma lista de edits brutos.
  const rawEdits: unknown[] = Array.isArray(raw.edits) ? raw.edits : [];
  if (rawEdits.length === 0) {
    // Formato antigo (files com conteúdo completo): converte cada arquivo
    // em substituição integral do conteúdo atual (anchor = arquivo todo).
    const legacy: unknown[] = Array.isArray(raw.files)
      ? raw.files
      : isRecord(raw.files)
        ? Object.entries(raw.files).map(([p, c]) => ({ path: p, content: c }))
        : [];
    for (const e of legacy) {
      if (!isRecord(e)) continue;
      const path = pickPath(e);
      if (!path) continue;
      const content = pickContent(e);
      if (content === null) continue;
      rawEdits.push({
        path,
        action: fileExists(path) ? 'update' : 'create',
        anchor: currentByPath.get(path)?.content ?? '',
        replacement: content,
      });
    }
  }
  // 2. aplica os edits em ordem sobre cópias dos arquivos atuais.
  type ModDraft = {
    path: string;
    action: 'create' | 'update' | 'delete';
    from_version: number;
    to_version: number;
    summary: string;
  };
  const working = new Map<string, string>();
  for (const [p, f] of currentByPath) if (!f.isDeleted) working.set(p, f.content);
  const canonical = new Map<string, ModDraft>();
  let editTextTotal = 0;
  for (const e of rawEdits.slice(0, MAX_EDITS)) {
    if (!isRecord(e)) continue;
    const path = pickPath(e);
    if (!path || path.length > 200 || path.includes('..')) continue;
    let action = normAction(e.action, path);
    const exists = fileExists(path);
    if (action === 'create' && exists) action = 'update';
    if (action === 'update' && !exists) action = 'create';
    if (action === 'delete') {
      if (!exists || canonical.has(path)) continue;
      const from = currentByPath.get(path)?.currentVersion ?? 0;
      canonical.set(path, {
        path,
        action,
        from_version: from,
        to_version: from + 1,
        summary: typeof e.summary === 'string' ? e.summary : '',
      });
      working.delete(path);
      continue;
    }
    const text = action === 'create' ? pickContent(e) : pickReplacement(e);
    if (text === null) continue;
    const cleanText = unescapeDoubleEscaped(text);
    if (cleanText.length > MAX_EDIT_TEXT_CHARS) continue;
    editTextTotal += cleanText.length;
    if (editTextTotal > MAX_EDIT_TEXT_TOTAL) break;
    if (action === 'create') {
      if (canonical.has(path)) continue;
      canonical.set(path, {
        path,
        action,
        from_version: 0,
        to_version: 1,
        summary: typeof e.summary === 'string' ? e.summary : '',
      });
      working.set(path, cleanText);
      continue;
    }
    // update por anchor: precisa existir exatamente uma vez no conteúdo
    // vigente (com os edits anteriores deste turno já aplicados).
    const anchorRaw = pickAnchor(e);
    if (anchorRaw === null) continue;
    const anchor = unescapeDoubleEscaped(anchorRaw);
    editTextTotal += anchor.length;
    if (editTextTotal > MAX_EDIT_TEXT_TOTAL) break;
    const current = working.get(path);
    if (current === undefined) continue;
    const first = current.indexOf(anchor);
    if (first === -1) continue;
    if (current.indexOf(anchor, first + anchor.length) !== -1) continue;
    working.set(path, current.slice(0, first) + cleanText + current.slice(first + anchor.length));
    if (canonical.has(path)) continue;
    const from = currentByPath.get(path)?.currentVersion ?? 0;
    canonical.set(path, {
      path,
      action,
      from_version: from,
      to_version: from + 1,
      summary: typeof e.summary === 'string' ? e.summary : '',
    });
  }
  const finalMods = [...canonical.values()];
  // 3. arquivos finais (conteúdo completo RESOLVIDO — o resto do turno
  // não muda: apply, fileVersions e o payload do checkpoint usam isso).
  const validatedFiles: ValidatedCheckpoint['files'] = finalMods.map((m) => ({
    path: m.path,
    action: m.action,
    content: m.action === 'delete' ? '' : (working.get(m.path) ?? ''),
  }));
  // Entradas do índice dos arquivos mudados: as do modelo (normalizadas)
  // ou, quando ele não descreveu o arquivo, as automáticas — o índice
  // nunca fica desatualizado. Deletes não têm entrada (a linha some).
  const modelIndexEntries: FileIndexEntry[] = [];
  const rawIndex: unknown[] = Array.isArray(cp.file_index) ? cp.file_index : [];
  for (const e of rawIndex) {
    if (!isRecord(e)) continue;
    const path = pickPath(e);
    if (!path || modelIndexEntries.some((x) => x.path === path)) continue;
    const summary = typeof e.summary === 'string' ? e.summary.trim().slice(0, 500) : '';
    const symbols = (Array.isArray(e.symbols) ? e.symbols : [])
      .filter((x): x is string => typeof x === 'string')
      .map((x) => x.trim())
      .filter((x) => x.length > 0 && x.length <= 100)
      .slice(0, 20);
    const dependencies = (Array.isArray(e.dependencies) ? e.dependencies : [])
      .filter((x): x is string => typeof x === 'string')
      .map((x) => x.trim())
      .filter((x) => x.length > 0 && x.length <= 200)
      .slice(0, 20);
    modelIndexEntries.push({ path, summary, symbols, dependencies });
  }
  const modelIndexByPath = new Map(modelIndexEntries.map((e) => [e.path, e]));
  const fileIndex: FileIndexEntry[] = validatedFiles
    .filter((f) => f.action !== 'delete')
    .map((f) => {
      const model = modelIndexByPath.get(f.path);
      if (!model) return autoIndexEntry(f.path, f.content);
      const auto = autoIndexEntry(f.path, f.content);
      return {
        path: f.path,
        summary: model.summary.length > 0 ? model.summary : auto.summary,
        symbols: model.symbols.length > 0 ? model.symbols : auto.symbols,
        dependencies: model.dependencies.length > 0 ? model.dependencies : auto.dependencies,
      };
    });
  // Sem mudança (formato v3, 11/12/2026): zero edits válidos só vale com
  // evidência POR CRITÉRIO — uma entrada em no_change_evidence para cada
  // critério de aceitação, com o arquivo que o cumpre e um trecho EXATO
  // desse arquivo que prova o critério (verificado aqui, no servidor).
  // Foi o loophole da tarefa 13 do Snake (10/12/2026): o modelo declarou
  // "sem alterações", o harness aprovou o boot e a tarefa foi marcada
  // concluída sem o src/particles.js existir. Sem evidência, o turno é
  // rejeitado (queima tentativa, passa o bastão) em vez de ir ao harness
  // como concluído. Sem nenhum arquivo no projeto, rejeita como antes.
  const noChange = finalMods.length === 0;
  let noChangeEvidence: Array<{ criterion: string; file: string; evidence: string }> = [];
  if (noChange) {
    // FALHA CONHECIDA (segunda rodada, F1): com erro registrado, "sem
    // mudança" é PROIBIDO — o jogo está quebrado e o modelo tem que
    // devolver edits que corrijam o erro. Foi assim que a tarefa 13
    // pausou em 3/3 (00:32–00:34): dois turnos fugiram do conserto
    // declarando "sem mudança" com o runtime quebrado. O prompt já não
    // oferece o caminho; aqui é a segunda trava (o modelo pode ignorar
    // o prompt, mas não o validador).
    if (task.lastFailureSource !== 'none') {
      return fail(
        `Há uma falha registrada nesta tarefa (última falha: ${task.lastFailureSource}) — "sem mudança" não vale aqui: o jogo está quebrado e você precisa devolver edits que corrijam o erro. Faça o trabalho em vez de declarar sem mudança.`
      );
    }
    if (state.files.every((f) => f.isDeleted)) {
      return fail('Nenhum arquivo válido na resposta — nenhum edit aplicável e nenhum arquivo no projeto.');
    }
    const rawEvidence: unknown[] = Array.isArray(cp.no_change_evidence) ? cp.no_change_evidence : [];
    const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
    const criteria = task.acceptanceCriteria;
    const used = new Set<number>();
    for (const entry of rawEvidence) {
      if (!isRecord(entry)) continue;
      const criterion = typeof entry.criterion === 'string' ? entry.criterion.trim() : '';
      const file = typeof entry.file === 'string' ? entry.file.trim() : '';
      const evidenceRaw = typeof entry.evidence === 'string' ? entry.evidence : '';
      if (!criterion || !file || evidenceRaw.trim().length < 10) continue;
      if (!fileExists(file)) continue;
      const evidence = unescapeDoubleEscaped(evidenceRaw.trim());
      const fileContent = working.get(file) ?? '';
      if (!fileContent.includes(evidence)) continue;
      let idx = criteria.findIndex((c, i) => !used.has(i) && norm(c) === norm(criterion));
      if (idx === -1) {
        const pos = rawEvidence.indexOf(entry);
        if (pos < criteria.length && !used.has(pos)) idx = pos;
      }
      if (idx === -1) continue;
      used.add(idx);
      noChangeEvidence.push({ criterion: criteria[idx]!, file, evidence });
    }
    if (used.size < criteria.length) {
      const missing = criteria.filter((_, i) => !used.has(i));
      return fail(`Sem mudança rejeitada: falta evidência de que os arquivos atuais cumprem: ${missing.join(' | ')}. Se o critério não está implementado, faça o trabalho em vez de declarar sem mudança.`);
    }
  }
  const payload: CheckpointRecord['payload'] = {
    operation_id: opId,
    task_id: task.id,
    agent_id: agentId,
    lease_epoch: nextEpoch,
    status: 'ready_for_validation',
    approach_strategy: approachStrategy,
    completed,
    remaining,
    modified_files: finalMods.map((m) => ({
      path: m.path,
      action: m.action,
      from_version: m.from_version,
      to_version: m.to_version,
      summary: m.summary,
    })),
    current_state: {
      is_runnable: isRunnable,
      exposed_debug_globals: Array.isArray(currentState.exposed_debug_globals)
        ? (currentState.exposed_debug_globals as string[])
        : ['window.__GAME_DEBUG__'],
      active_contracts: isRecord(currentState.active_contracts)
        ? (currentState.active_contracts as Record<string, string>)
        : task.interfaceContract,
    },
    // O teste REAL ainda não rodou: o harness do navegador decide.
    test_result: {
      executed: false,
      passed: false,
      failure_source: 'none',
      harness_run_id: null,
      nonce: null,
      project_snapshot_hash: null,
      tested_files: noChange
        ? state.files
            .filter((f) => !f.isDeleted)
            .map((f) => ({ path: f.path, version: f.currentVersion }))
        : validatedFiles.map((f) => {
            const entry = finalMods.find((m) => m.path === f.path);
            return { path: f.path, version: entry?.to_version ?? 1 };
          }),
      fps_measured: null,
      logs: ['[HARNESS] Aguardando execução no navegador (aba Preview).'],
    },
    risks,
    instructions_for_successor: instructionsForSuccessor,
    no_change_evidence: noChangeEvidence,
    file_index: fileIndex,
  };
  return { ok: true, value: { payload, files: validatedFiles, noChange, fileIndex } };
}

export interface RunLiveTurnInput {
  supabase: SupabaseClient;
  ownerId: string;
  state: StudioProjectState;
  agents: AgentWithUsage[];
  /** Turno disparado pela continuação automática (só muda a mensagem da Equipe). */
  auto?: boolean;
  /** Assets do projeto (lista para o prompt do turno). */
  assets?: AssetSummary[];
}

/**
 * Executa 1 turno live: escolhe tarefa + agente, chama o modelo, valida,
 * aplica e deixa a tarefa em `validating` para o harness aprovar.
 * Não lança: falhas do provedor viram passagem de bastão e mensagem.
 */
export async function runLiveTurn(input: RunLiveTurnInput): Promise<LiveTurnResult> {
  const { supabase, ownerId, state, auto = false, assets = [] } = input;
  let { agents } = input;
  const now = new Date();
  const nowIso = now.toISOString();

  const validatingTask = state.tasks.find((t) => t.status === 'validating');
  if (validatingTask) {
    return {
      state,
      message: `A tarefa “${validatingTask.title}” está aguardando o teste do navegador. Abra a aba Preview para o teste rodar e aprovar o turno.`,
      equipe: [],
      pedidos: null,
    };
  }

  const nextTask = findNextTask(state);
  if (!nextTask) {
    if (state.tasks.length === 0) {
      return {
        state,
        message: 'Nenhuma tarefa ainda. Faça um pedido no chat de Pedidos para o planejador criar as tarefas.',
        equipe: [],
        pedidos: null,
      };
    }
    const allDone = state.tasks.every((t) => t.status === 'completed');
    return {
      state: allDone ? { ...state, status: 'completed' } : state,
      message: allDone
        ? 'Todas as tarefas foram concluídas!'
        : 'Nenhuma tarefa elegível agora (dependências ou agentes indisponíveis).',
      equipe: [],
      pedidos: null,
    };
  }

  const lastDispatchedById = new Map(
    state.agents.map((a) => [a.id, a.lastDispatchedAt] as [string, string | null])
  );
  // Disjuntor (Fase 1, item 3): antes de escolher, quem falhou 2x seguidas
  // nos últimos 60 min ganha cooldown de 30 min e sai desta seleção.
  agents = await applyCircuitBreaker(supabase, agents);
  const contexts = buildLiveAgentContexts(agents, lastDispatchedById);
  // Entradas de capacidade (Fase 1, item 2): carregadas sob demanda, só
  // quando uma falha de qualidade precisa escolher o sucessor — 1 consulta
  // por agente em provider_limits, com cache no turno.
  let capacityEntriesCache: CapacityEntry[] | null = null;
  async function loadCapacityEntries(): Promise<CapacityEntry[]> {
    if (capacityEntriesCache) return capacityEntriesCache;
    const entries: CapacityEntry[] = [];
    for (const a of agents) {
      const limit = await loadProviderLimit(supabase, a.providerKind, a.modelName, a.baseUrl);
      entries.push({
        agentId: a.id,
        providerKind: a.providerKind,
        modelName: a.modelName,
        baseUrl: a.baseUrl,
        priceInPer1m: a.priceInPer1m,
        priceOutPer1m: a.priceOutPer1m,
        isEnabled: a.isEnabled,
        contextWindowTokens: limit?.contextWindowTokens ?? null,
        maxOutputTokens: limit?.maxOutputTokens ?? null,
      });
    }
    capacityEntriesCache = entries;
    return entries;
  }
  // Tarefa com sucessor designado (passagem de bastão): o sucessor assume
  // de verdade; só escolhe outro agente se ele ficou indisponível.
  const assignedCtx =
    nextTask.assignedAgentId != null
      ? selectNextAvailableAgent(
          contexts.filter((c) => c.id === nextTask.assignedAgentId),
          nextTask.requiredCapabilities,
          null,
          now
        )
      : null;
  const chosenCtx =
    assignedCtx ??
    selectNextAvailableAgent(contexts, nextTask.requiredCapabilities, null, now);
  if (!chosenCtx) {
    return {
      state,
      message:
        'Nenhum agente disponível no momento (todos em cooldown, pausados ou com o orçamento do dia esgotado). Verifique a aba APIs.',
      equipe: [],
      pedidos: null,
    };
  }
  const chosen = agents.find((a) => a.id === chosenCtx.id)!;
  const opId = crypto.randomUUID();
  const nextEpoch = state.leaseEpoch + 1;
  const cpId = `cp-${crypto.randomUUID().slice(0, 8)}`;

  let row: AgentRow | null;
  try {
    row = await getAgentWithKey(supabase, chosen.id);
  } catch {
    row = null;
  }
  if (!row) {
    return { state, message: 'Agente não encontrado.', equipe: [], pedidos: null };
  }
  let apiKey: string;
  try {
    apiKey = decryptApiKey(row.apiKeyEnc);
  } catch (error) {
    if (error instanceof KeysSecretMissingError) {
      return { state, message: error.message, equipe: [], pedidos: null };
    }
    return {
      state,
      message: 'Não consegui ler a chave salva deste agente. Cadastre a chave de novo na aba APIs.',
      equipe: [],
      pedidos: null,
    };
  }

  const config: AgentConfig = {
    id: row.id,
    displayName: row.displayName,
    providerKind: row.providerKind,
    baseUrl: row.baseUrl,
    modelName: row.modelName,
    apiKey,
  };
  // Índice de arquivos do jogo: o mapa compartilhado que o prompt usa
  // (resumos + símbolos + dependências vindos da tabela project_file_index).
  const indexBefore = await loadFileIndex(supabase, state.id);
  // Limite real do modelo (tabela provider_limits): o teto de saída do
  // turno cabe no TPM conhecido, para não bater no muro do provedor.
  const providerLimit = await loadProviderLimit(
    supabase,
    row.providerKind,
    row.modelName,
    row.baseUrl ?? ''
  );
  const { system, user: userPrompt } = buildTurnPrompt(state, nextTask, opId, row.id, nextEpoch, assets, indexBefore);
  const promptTokens = Math.ceil((system.length + userPrompt.length) / 4);
  const maxOutputTokens = effectiveOutputCap(promptTokens, providerLimit);

  let result;
  try {
    result = await invoke(config, {
      system,
      messages: [{ role: 'user', content: userPrompt }],
      maxOutputTokens,
      lowThinking: true,
      jsonSchema: TURN_JSON_SCHEMA,
    });
  } catch (error) {
    const code = errorCodeOf(error);
    // O erro vira conhecimento: 413/429 informando o limite grava o muro
    // real em provider_limits (nunca lança; o próximo turno já respeita).
    await learnProviderLimit(
      supabase,
      row.providerKind,
      row.modelName,
      row.baseUrl ?? '',
      error instanceof Error ? error.message : ''
    );
    // O corpo do erro do provedor (primeiros ~500 caracteres, já capturados
    // pelo adapter em error.message) vai para a Equipe: um HTTP 400 sem
    // causa registrada não se diagnostica — o turno some sem explicação.
    const providerDetail =
      error instanceof Error && error.message ? error.message.slice(0, 500) : '';
    const detailSuffix = providerDetail ? ` Detalhe do provedor: ${providerDetail}` : '';
    await recordUsageEvent(supabase, {
      ownerId,
      agentId: row.id,
      agentName: row.displayName,
      providerKind: row.providerKind,
      modelName: row.modelName,
      projectId: state.id,
      kind: 'turno',
      inputTokens: 0,
      outputTokens: 0,
      costUsd: null,
      ok: false,
      errorCode: code,
      errorDetail: providerDetail,
    });
    const is429 = error instanceof RateLimitError;
    // Falha TRANSITÓRIA do provedor (429, 413, 5xx, timeout): o laço pode
    // tentar de novo sozinho (retry automático, máx. 2 por tarefa — ver
    // StudioDashboard). Erros persistentes (sem créditos, chave, modelo)
    // e respostas inválidas NÃO são transitórios: o bastão já cobre.
    // Fase 1, item 5: o retry-after é o valor REAL do provedor, com
    // clamp [10, 300]s (antes [30, 120]) — esperar o tempo certo em vez
    // de tentar cedo demais e tomar outro 429, ou tarde demais.
    const transientRetryAfter: number | null =
      code === 'rate_limit'
        ? Math.min(Math.max(error instanceof RateLimitError ? error.retryAfterSeconds : 60, 10), 300)
        : code === 'provider_413'
          ? 60
          : code === 'provider_500' || code === 'provider_502' || code === 'provider_503' || code === 'timeout'
            ? 15
            : null;
    const cooldownById = new Map<string, string>();
    if (is429) {
      // O cooldown usa o MESMO valor (com clamp) que o laço vai esperar:
      // o agente volta quando a nova tentativa dispara. O valor bruto do
      // provedor fica no error_detail do evento de uso.
      const seconds = transientRetryAfter ?? 60;
      const until = new Date(Date.now() + seconds * 1000).toISOString();
      cooldownById.set(row.id, until);
      await updateAgent(supabase, row.id, { cooldownUntil: until });
    }
    // Timeout: o provedor estava lento. Um cooldown curto (5 min) evita
    // que ele seja o primeiro escolhido em todo turno — falhas não somam
    // tokens, então ele ficaria em 0% para sempre e travaria cada turno
    // por 8s antes do bastão passar para quem funciona.
    if (code === 'timeout') {
      const until = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      cooldownById.set(row.id, until);
      try {
        await updateAgent(supabase, row.id, { cooldownUntil: until });
      } catch {
        /* o bastão continua mesmo sem o cooldown */
      }
    }
    // Erro persistente (sem créditos, chave inválida, modelo inexistente):
    // não se resolve sozinho e, com 0% do orçamento usado, o agente seria o
    // primeiro escolhido em todo turno. Pausa para o próximo turno já cair
    // num agente que funciona. Reative na aba APIs depois de resolver.
    const persistent =
      code === 'no_credits' || code === 'auth' || code === 'model_not_found';
    if (persistent) {
      try {
        await updateAgent(supabase, row.id, { isEnabled: false });
      } catch {
        /* a pausa é um detalhe; o bastão continua */
      }
    }
    const failureKind = classifyProviderErrorCode(code);
    // Fase 1, item 2: o sucessor da falha de qualidade repetida sobe por
    // capacidade (degrau acima entre os gratuitos); indisponibilidade
    // continua passando o bastão pelo seletor antigo (menor % do dia).
    const successorCtx =
      failureKind === 'quality'
        ? await selectQualitySuccessor(
            contexts,
            nextTask.requiredCapabilities,
            await loadCapacityEntries(),
            row.id,
            now
          )
        : selectNextAvailableAgent(
            contexts,
            nextTask.requiredCapabilities,
            row.id,
            now
          );
    const successor = successorCtx ? agents.find((a) => a.id === successorCtx.id) : null;
    // Fase 1, item 1: falha de QUALIDADE (ex.: provider_400 =
    // json_validate_failed do Groq) não passa o bastão de primeira — o
    // MESMO agente tenta de novo uma vez com o erro exato. Só na segunda
    // falha seguida sobe para o próximo. Indisponibilidade passa o bastão
    // como sempre e fecha o episódio de qualidade (flag desliga).
    const qualityDesignation =
      failureKind === 'quality'
        ? designateQualityNext(
            contexts,
            nextTask.requiredCapabilities,
            nextTask,
            row.id,
            providerDetail || translateErrorCode(code),
            successor?.id ?? null,
            now
          )
        : null;
    const designatedAgentId =
      qualityDesignation !== null
        ? qualityDesignation.designatedAgentId
        : successor?.id ?? null;
    const designatedAgent = designatedAgentId
      ? agents.find((a) => a.id === designatedAgentId) ?? null
      : null;
    const retrySameAgent = qualityDesignation?.retrySameAgent === true;
    const synced = syncStateAgents(state, agents, new Map(), new Map(), cooldownById, now);
    const nextState: StudioProjectState = {
      ...state,
      agents: synced,
      leaseEpoch: nextEpoch,
      tasks: state.tasks.map((t) =>
        t.id === nextTask.id
          ? {
              ...t,
              status: designatedAgent ? ('assigned' as const) : ('pending' as const),
              assignedAgentId: designatedAgent?.id ?? null,
              qualityRetryUsed:
                failureKind === 'quality'
                  ? (qualityDesignation?.qualityRetryUsed ?? false)
                  : false,
              lastQualityError:
                failureKind === 'quality'
                  ? (qualityDesignation?.lastQualityError ?? null)
                  : null,
            }
          : t
      ),
      events: [
        {
          id: `evt-${crypto.randomUUID()}`,
          taskId: nextTask.id,
          agentId: row.id,
          actorType: 'system' as const,
          layer: 'raw' as const,
          eventType: is429
            ? 'agent_429_handoff'
            : retrySameAgent
              ? 'agent_quality_retry'
              : 'agent_failed_handoff',
          summary: is429
            ? `${row.displayName} caiu por limite (429). Bastão transferido para ${designatedAgent?.displayName ?? 'fila de espera'} (epoch ${nextEpoch}).`
            : retrySameAgent
              ? `${row.displayName} falhou com erro de qualidade (${translateErrorCode(code)}). Ele tenta de novo com o erro exato (epoch ${nextEpoch}).`
              : `${row.displayName} falhou (${translateErrorCode(code)}). Bastão transferido para ${designatedAgent?.displayName ?? 'fila de espera'}.${persistent ? ` ${row.displayName} foi pausado automaticamente.` : ''}`,
          createdAt: nowIso,
        },
        ...state.events,
      ],
    };
    return {
      state: nextState,
      message: is429
        ? `${row.displayName} bateu no limite (429) e passou o bastão para ${designatedAgent?.displayName ?? 'a fila'}. Toque em Executar para continuar.`
        : retrySameAgent
          ? `${row.displayName} falhou com erro de qualidade: ${translateErrorCode(code)}${detailSuffix} Ele tenta de novo com o erro exato.`
          : `${row.displayName} falhou: ${translateErrorCode(code)}${detailSuffix}${persistent ? ' Ele foi pausado automaticamente — reative na aba APIs depois de resolver.' : ''} ${designatedAgent ? `${designatedAgent.displayName} assumiu — toque em Executar para continuar.` : 'Nenhum outro agente disponível.'}`,
      equipe: [
        {
          agentId: row.id,
          authorName: row.displayName,
          content: is429
            ? `${row.displayName} caiu por limite (429) na tarefa “${nextTask.title}” e passou o bastão para ${designatedAgent?.displayName ?? 'a fila de espera'}. Nada foi perdido.`
            : retrySameAgent
              ? `${row.displayName} falhou na tarefa “${nextTask.title}” com erro de qualidade: ${translateErrorCode(code)}${detailSuffix} Ele tenta de novo com o erro exato no próximo turno.`
              : `${row.displayName} falhou na tarefa “${nextTask.title}”: ${translateErrorCode(code)}${detailSuffix}${persistent ? ' Ele foi pausado automaticamente.' : ''} ${designatedAgent ? `${designatedAgent.displayName} assume no próximo turno.` : 'Sem sucessor disponível.'}`,
          tag: 'bastao',
        },
      ],
      pedidos: null,
      retryable: transientRetryAfter !== null ? { retryAfterSeconds: transientRetryAfter } : null,
      // Retry de qualidade (Fase 1, item 1): o laço continua sozinho
      // para o retry do mesmo agente (ou para a subida, quando o retry
      // já foi usado). Indisponibilidade não marca: o laço para e a
      // usuária toca em Executar, como antes.
      continueWithSuccessor:
        qualityDesignation !== null && designatedAgent !== null ? true : undefined,
      qualityRetry: retrySameAgent ? true : undefined,
    };
  }

  const totalTokens = result.usage.inputTokens + result.usage.outputTokens;
  const turnCost = computeCostUsd(
    result.usage.inputTokens,
    result.usage.outputTokens,
    row.priceInPer1m,
    row.priceOutPer1m
  );

  let parsed: unknown;
  try {
    parsed = extractJson(result.text);
  } catch {
    parsed = null;
  }
  const validated = parsed
    ? validateCheckpoint(parsed, nextTask, opId, row.id, nextEpoch, state)
    : { ok: false as const, error: 'A resposta do modelo não trouxe JSON válido.' };

  if (!validated.ok) {
    const attemptCount = nextTask.attemptCount + 1;
    const blocked = attemptCount >= nextTask.maxAttempts;
    const successorCtx = blocked
      ? null
      : await selectQualitySuccessor(
          contexts,
          nextTask.requiredCapabilities,
          await loadCapacityEntries(),
          row.id,
          now
        );
    const successor = successorCtx ? agents.find((a) => a.id === successorCtx.id) : null;
    // Fase 1, item 1: resposta inválida é falha de QUALIDADE — o MESMO
    // agente tenta de novo uma vez com o erro exato e o resumo do que ele
    // mesmo tentou. Só depois sobe para o próximo. O resumo vem do
    // checkpoint parseado (quando parseou) ou da resposta bruta (quando
    // nem o JSON veio).
    const triedSummary =
      parsed && isRecord(parsed) && isRecord(parsed.checkpoint)
        ? [
            typeof parsed.checkpoint.approach_strategy === 'string' &&
            parsed.checkpoint.approach_strategy.trim()
              ? `tentou: ${String(parsed.checkpoint.approach_strategy).trim().slice(0, 200)}`
              : '',
            Array.isArray(parsed.checkpoint.completed) &&
            parsed.checkpoint.completed.length > 0
              ? `disse ter feito: ${(parsed.checkpoint.completed as unknown[])
                  .filter((c): c is string => typeof c === 'string')
                  .join('; ')
                  .slice(0, 200)}`
              : '',
          ]
            .filter(Boolean)
            .join(' — ')
        : result.text
          ? `resposta bruta: ${result.text.slice(0, 200)}`
          : '';
    const qualityErrorDetail = triedSummary
      ? `${validated.error} ${triedSummary}`
      : validated.error;
    // Fase 1, item 4: resposta inválida não é mais 'provider' — o código
    // próprio é 'invalid_response' e o detalhe vai para error_detail, para
    // o diagnóstico não misturar validação local com erro do provedor.
    await recordUsageEvent(supabase, {
      ownerId,
      agentId: row.id,
      agentName: row.displayName,
      providerKind: row.providerKind,
      modelName: row.modelName,
      projectId: state.id,
      kind: 'turno',
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      costUsd: turnCost,
      ok: false,
      errorCode: 'invalid_response',
      errorDetail: qualityErrorDetail,
    });
    const qualityDesignation = blocked
      ? null
      : designateQualityNext(
          contexts,
          nextTask.requiredCapabilities,
          nextTask,
          row.id,
          qualityErrorDetail,
          successor?.id ?? null,
          now
        );
    const retrySameAgent = qualityDesignation?.retrySameAgent === true;
    const designatedAgentId = blocked
      ? null
      : (qualityDesignation?.designatedAgentId ?? null);
    const designatedAgent = designatedAgentId
      ? agents.find((a) => a.id === designatedAgentId) ?? null
      : null;
    const synced = syncStateAgents(
      state,
      agents,
      new Map([[row.id, totalTokens]]),
      turnCost !== null ? new Map([[row.id, turnCost]]) : new Map(),
      new Map(),
      now
    );
    const nextState: StudioProjectState = {
      ...state,
      agents: synced.map((a) =>
        a.id === row.id ? { ...a, lastDispatchedAt: nowIso } : a
      ),
      totalCostUsd: Number((state.totalCostUsd + (turnCost ?? 0)).toFixed(6)),
      tasks: state.tasks.map((t) =>
        t.id === nextTask.id
          ? {
              ...t,
              attemptCount,
              status: blocked
                ? ('blocked_user' as const)
                : designatedAgent
                  ? ('assigned' as const)
                  : ('pending' as const),
              assignedAgentId: designatedAgent?.id ?? null,
              lastFailureSource: 'game_assertion' as const,
              qualityRetryUsed: blocked
                ? false
                : (qualityDesignation?.qualityRetryUsed ?? false),
              lastQualityError: blocked
                ? null
                : (qualityDesignation?.lastQualityError ?? null),
            }
          : t
      ),
      events: [
        {
          id: `evt-${crypto.randomUUID()}`,
          taskId: nextTask.id,
          agentId: row.id,
          actorType: 'system' as const,
          layer: 'raw' as const,
          eventType: 'invalid_checkpoint',
          summary: `${row.displayName} devolveu uma resposta inválida (${validated.error}). Tentativa ${attemptCount}/${nextTask.maxAttempts}. Resposta bruta (primeiros 2000 caracteres): ${result.text.slice(0, 2000)}`,
          createdAt: nowIso,
        },
        ...state.events,
      ],
    };
    return {
      state: nextState,
      message: blocked
        ? `A tarefa “${nextTask.title}” travou após ${nextTask.maxAttempts} tentativas inválidas. Veja o chat de Pedidos.`
        : retrySameAgent
          ? `Resposta inválida de ${row.displayName} (${validated.error}). Ele tenta de novo com o erro exato.`
          : `Resposta inválida de ${row.displayName} (${validated.error}). ${designatedAgent ? `${designatedAgent.displayName} assume — toque em Executar para continuar.` : 'Sem outro agente disponível.'}`,
      equipe: [
        {
          agentId: row.id,
          authorName: row.displayName,
          content: retrySameAgent
            ? `Resposta inválida de ${row.displayName} na tarefa “${nextTask.title}”: ${validated.error} Ele tenta de novo com o erro exato.`
            : `Resposta inválida de ${row.displayName} na tarefa “${nextTask.title}”: ${validated.error} ${designatedAgent ? `${designatedAgent.displayName} assume com a nota do antecessor.` : 'Sem sucessor.'}`,
          tag: 'risco',
        },
      ],
      pedidos: blocked
        ? `A tarefa “${nextTask.title}” travou após ${nextTask.maxAttempts} tentativas (respostas inválidas). Me diga como quer seguir — posso tentar outra abordagem ou simplificar a tarefa.`
        : null,
      // Resposta inválida (F7): o laço continua sozinho — com o MESMO
      // agente (retry de qualidade) ou com o sucessor (subida, quando o
      // retry já foi usado). Bloqueada ou sem sucessor, não marca: o
      // laço para e a usuária decide.
      continueWithSuccessor: !blocked && designatedAgent !== null,
      qualityRetry: retrySameAgent ? true : undefined,
    };
  }

  // Aplicar os arquivos (validação de from_version já passou).
  const { payload, files } = validated.value;
  const updatedFiles = [...state.files];
  const newVersions = [...state.fileVersions];
  for (const f of files) {
    const idx = updatedFiles.findIndex((x) => x.path === f.path);
    const mod = payload.modified_files.find((m) => m.path === f.path)!;
    if (f.action === 'create') {
      const fileId = `file-${crypto.randomUUID().slice(0, 8)}`;
      updatedFiles.push({
        id: fileId,
        path: f.path,
        currentVersion: 1,
        content: f.content,
        isDeleted: false,
        updatedByAgent: row.id,
        updatedAt: nowIso,
      });
      newVersions.push({
        id: `ver-${crypto.randomUUID().slice(0, 8)}`,
        fileId,
        path: f.path,
        version: 1,
        content: f.content,
        isDeleted: false,
        checkpointId: cpId,
        createdByAgent: row.id,
        createdAt: nowIso,
      });
    } else if (f.action === 'update') {
      updatedFiles[idx] = {
        ...updatedFiles[idx],
        currentVersion: mod.to_version,
        content: f.content,
        isDeleted: false,
        updatedByAgent: row.id,
        updatedAt: nowIso,
      };
      newVersions.push({
        id: `ver-${crypto.randomUUID().slice(0, 8)}`,
        fileId: updatedFiles[idx].id,
        path: f.path,
        version: mod.to_version,
        content: f.content,
        isDeleted: false,
        checkpointId: cpId,
        createdByAgent: row.id,
        createdAt: nowIso,
      });
    } else {
      updatedFiles[idx] = {
        ...updatedFiles[idx],
        currentVersion: mod.to_version,
        content: '',
        isDeleted: true,
        updatedByAgent: row.id,
        updatedAt: nowIso,
      };
      newVersions.push({
        id: `ver-${crypto.randomUUID().slice(0, 8)}`,
        fileId: updatedFiles[idx].id,
        path: f.path,
        version: mod.to_version,
        content: '',
        isDeleted: true,
        checkpointId: cpId,
        createdByAgent: row.id,
        createdAt: nowIso,
      });
    }
  }

  // Índice: sincroniza a tabela com os arquivos (upsert + delete).
  // Falha aqui falha o turno (sem salvar o estado, sem queimar tentativa).
  await syncFileIndex(supabase, ownerId, state.id, indexBefore, updatedFiles, validated.value.fileIndex);

  await recordUsageEvent(supabase, {
    ownerId,
    agentId: row.id,
    agentName: row.displayName,
    providerKind: row.providerKind,
    modelName: row.modelName,
    projectId: state.id,
    kind: 'turno',
    inputTokens: result.usage.inputTokens,
    outputTokens: result.usage.outputTokens,
    costUsd: turnCost,
    ok: true,
  });

  const checkpoint: CheckpointRecord = {
    id: cpId,
    operationId: opId,
    taskId: nextTask.id,
    agentId: row.id,
    turnNumber: state.checkpoints.length + 1,
    leaseEpoch: nextEpoch,
    status: 'ready_for_validation',
    payload,
    tokensSpent: totalTokens,
    costUsd: turnCost ?? 0,
    createdAt: nowIso,
  };
  const synced = syncStateAgents(
    state,
    agents,
    new Map([[row.id, totalTokens]]),
    turnCost !== null ? new Map([[row.id, turnCost]]) : new Map(),
    new Map(),
    now
  );
  // O número da tarefa é a posição dela na lista (sequenceOrder, 1-based):
  // a fórmula antiga (não-pendentes + 1) derivava com o tempo — a tarefa
  // 13 do Snake apareceu como "tarefa 15" na Equipe (00:28) enquanto a
  // aba Tarefas mostra a 13ª da lista. sequenceOrder é o número canônico
  // (o planejador numera 1, 2, 3… na criação); o índice é só o fallback.
  const taskNumber =
    typeof nextTask.sequenceOrder === 'number' && nextTask.sequenceOrder >= 1
      ? nextTask.sequenceOrder
      : state.tasks.findIndex((t) => t.id === nextTask.id) + 1;
  const nextState: StudioProjectState = {
    ...state,
    status: 'active',
    activeAgentId: row.id,
    activeTaskId: nextTask.id,
    activeOperationId: opId,
    leaseEpoch: nextEpoch,
    totalCostUsd: Number((state.totalCostUsd + (turnCost ?? 0)).toFixed(6)),
    agents: synced.map((a) =>
      a.id === row.id ? { ...a, lastDispatchedAt: nowIso } : a
    ),
    tasks: state.tasks.map((t) =>
      t.id === nextTask.id
        ? {
            ...t,
            status: 'validating' as const,
            assignedAgentId: row.id,
            // O turno deu certo: o episódio de falha fecha (a flag e o
            // erro exato não valem mais para a próxima falha).
            qualityRetryUsed: false,
            lastQualityError: null,
          }
        : t
    ),
    files: updatedFiles,
    fileVersions: newVersions,
    checkpoints: [checkpoint, ...state.checkpoints],
    events: [
      {
        id: `evt-${crypto.randomUUID()}`,
        taskId: nextTask.id,
        agentId: row.id,
        actorType: 'agent' as const,
        layer: 'raw' as const,
        eventType: 'task_submitted',
        summary: `${row.displayName} enviou o código da tarefa “${nextTask.title}” (epoch ${nextEpoch}). Aguardando o teste do navegador.`,
        createdAt: nowIso,
      },
      ...state.events,
    ],
  };
  return {
    state: nextState,
    message: validated.value.noChange
      ? `${row.displayName} confirmou que os arquivos da tarefa “${nextTask.title}” já estão completos (sem alterações). Abra a aba Preview para o teste confirmar e aprovar o turno.`
      : `${row.displayName} enviou o código da tarefa “${nextTask.title}”. Abra a aba Preview para o teste rodar e aprovar o turno.`,
    equipe: [
      {
        agentId: row.id,
        authorName: row.displayName,
        content: `${row.displayName} assumiu a tarefa ${taskNumber} “${nextTask.title}” (menor uso do dia: ${chosen.usedTodayPct}%)${auto ? ' — continuação automática' : ''}${validated.value.noChange ? ' sem alterações (os arquivos já estavam completos)' : ' e enviou o código'} — aguardando o teste do navegador.`,
        tag: 'assumiu',
      },
    ],
    pedidos: null,
  };
}
