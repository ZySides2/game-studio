/**
 * Turno live da Fase 4 (briefing, seção 8.2).
 *
 * Usa SEMPRE os agentes de `ai_agents` (nunca chaves de variáveis de
 * ambiente, nunca os agentes do estado do projeto). Escolhe a tarefa
 * elegível e o agente (menor % do orçamento do dia, desempate por quem
 * trabalhou há mais tempo), chama o modelo exigindo JSON com checkpoint
 * v2 + arquivos INTEIROS, valida por schema, confere `from_version`,
 * aplica, grava checkpoint e eventos, e deixa a tarefa em `validating`
 * para o harness do navegador aprovar.
 *
 * 429 grava `cooldown_until` e passa o bastão; outra falha do provedor
 * ou resposta inválida também passa o bastão quando há sucessor.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { selectNextAvailableAgent, type AgentContext } from '@/lib/state-machine/task-state-machine';
import {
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
  ProjectTask,
  StudioProjectState,
} from '@/lib/types';
import type { EquipeTag } from '@/lib/chat/project';
import { extractJson } from '@/lib/live/planner';
import { formatAssetSize, type AssetSummary } from '@/lib/assets/types';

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
}

/**
 * Teto de saída do turno (16384 desde 10/12/2026; era 6144). O teto cobre
 * raciocínio + JSON juntos: os modelos Groq gpt-oss pensam antes de responder
 * e o pensamento conta nos tokens de saída (docs da Groq: o raciocínio é
 * "part of the token output" e max_completion_tokens limita raciocínio +
 * resposta). Com 6144, o jogo cresceu até o JSON (main.js inteiro + arquivo
 * novo + checkpoint, ~3,5 mil tokens) mais o raciocínio não caber mais: o
 * provedor cortava a geração no meio do JSON e devolvia HTTP 400
 * json_validate_failed (tarefa 13, os dois Groq — o 20b com failed_generation
 * vazio, o 120b com o checkpoint parcial). A geração real fica em ~6-7 mil
 * tokens, abaixo do TPM gratuito da Groq (8 mil/min). Se voltar a falhar por
 * teto, o próximo passo é reasoning_effort 'low' no adapter (ver docs/05).
 */
const MAX_TURN_OUTPUT_TOKENS = 16384;
const MAX_PROMPT_FILES_CHARS = 40000;
const MAX_FILE_CONTENT_CHARS = 12000;
const MAX_MODIFIED_FILES = 6;
const MAX_FILE_CONTENT_TOTAL = 60000;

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
  }
  return parts.join('\n');
}

function buildTurnPrompt(
  state: StudioProjectState,
  task: ProjectTask,
  opId: string,
  agentId: string,
  nextEpoch: number,
  assets: AssetSummary[] = []
): { system: string; user: string } {
  let totalChars = 0;
  const filesText = state.files
    .filter((f) => !f.isDeleted)
    .map((f) => {
      const remaining = MAX_PROMPT_FILES_CHARS - totalChars;
      const content =
        f.content.length > MAX_FILE_CONTENT_CHARS || f.content.length > remaining
          ? `${f.content.slice(0, Math.max(0, Math.min(MAX_FILE_CONTENT_CHARS, remaining)))}${'\n…(conteúdo cortado para caber no prompt — devolva o arquivo inteiro mesmo assim)'}`
          : f.content;
      totalChars += content.length;
      return `--- ${f.path} (versão atual ${f.currentVersion}) ---\n${content}`;
    })
    .join('\n\n');
  const system = `Você é um agente de desenvolvimento de jogos HTML5 em uma equipe multi-IA. Escreva código real e jogável, sem placeholders. Regras duras: responda APENAS com JSON válido no formato {"checkpoint": {...}, "files": [{"path": "...", "action": "create|update|delete", "content": "..."}]}; os arquivos vão INTEIROS (nunca diff por linha); no máximo ~200 linhas alteradas no total; ES Modules nativos, sem bundler; index.html com canvas #game 800x500 e <script type="module" src="./src/main.js">; exponha o estado em window.__GAME_DEBUG__; zero erros de runtime.
O checkpoint segue o schema v2 e TODOS os campos abaixo são obrigatórios — não omita nenhum:
- operation_id, task_id, agent_id, lease_epoch: copie exatamente os valores informados abaixo.
- status: um destes — in_progress, ready_for_validation, handoff_limit, handoff_429, completed, failed. Use ready_for_validation quando a tarefa estiver pronta para testar.
- approach_strategy: 1 a 2 frases curtas dizendo O QUE você vai fazer neste turno. Exemplo: "Criar index.html com canvas 800x500 e src/main.js com o loop de desenho e o jogador controlado pelas setas."
- completed: array de strings com o que foi feito neste turno. Exemplo: ["criei index.html", "criei src/main.js com o loop"].
- remaining: array de strings com o que ainda falta. Pode ser [] se nada faltar.
- modified_files: um item por arquivo mudado: {"path": "src/main.js", "action": "create", "from_version": 0, "to_version": 1, "summary": "cria o loop do jogo"}. from_version é a versão atual do arquivo (0 para criar) e to_version = from_version + 1.
- files: um item por arquivo com o CONTEÚDO COMPLETO: {"path": "index.html", "action": "create", "content": "<!DOCTYPE html>\\n<html>...</html>"}. Dentro de content, as quebras de linha são escritas como \\n (barra + n) no JSON — nunca escreva \\\\n (barra + barra + n), senão o arquivo chega com os caracteres literais e quebra. Todo arquivo precisa dos três campos (path, action e content); para delete, content pode ser "". Use exatamente esses nomes — não use filename, code ou contents. O conteúdo mora em files; modified_files só descreve a mudança (sem content).
- current_state: objeto {"is_runnable": true, "exposed_debug_globals": ["window.__GAME_DEBUG__"], "active_contracts": {...}}.
- test_result: objeto com o resultado do seu teste; pode ser {} se você ainda não testou (o teste real roda no navegador depois).
- risks: array com no máximo 3 strings (pode ser []).
- instructions_for_successor: no mínimo 15 caracteres, concreta (módulo, função, contrato). Exemplo: "Se o loop travar, revise o requestAnimationFrame em src/main.js mantendo o canvas #game 800x500."
- Sem mudança: se os arquivos atuais já cumprem todos os critérios da tarefa e não há nada para mudar, devolva files: [] e diga em completed que nada precisou mudar — o teste do navegador vai confirmar. Nunca devolva arquivos com content vazio fingindo mudança.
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
    `Arquivos atuais:\n${filesText || '(nenhum arquivo ainda — crie index.html e src/main.js)'}`,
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
    files: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          action: { type: 'string' },
          content: { type: 'string' },
        },
        required: ['path', 'action', 'content'],
      },
    },
  },
  required: ['checkpoint', 'files'],
};

interface ValidatedCheckpoint {
  payload: CheckpointRecord['payload'];
  files: { path: string; action: 'create' | 'update' | 'delete'; content: string }[];
  /** Turno sem alteração: o modelo confirmou que os arquivos atuais já cumprem a tarefa. */
  noChange?: boolean;
}

const FAILURE_SOURCES = ['none', 'game_runtime', 'game_assertion', 'harness_error'] as const;

function validateCheckpoint(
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
  // Arquivos: o modelo varia o formato (o schema com strict:false não
  // impõe os campos, e o exemplo de modified_files não tem content — o
  // modelo confunde as duas listas, usa outros nomes de campo ou omite o
  // content de delete). Em vez de descartar o turno inteiro por um
  // arquivo fora do formato, normaliza o recuperável e descarta só as
  // entradas sem salvação. Só rejeita quando não sobra NENHUM arquivo
  // válido — isso sim é irrecuperável.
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
  const rawFileEntries: unknown[] = Array.isArray(raw.files)
    ? raw.files
    : isRecord(raw.files)
      ? Object.entries(raw.files).map(([p, c]) => ({ path: p, content: c }))
      : [];
  const contentsByPath = new Map<string, string>();
  for (const e of rawFileEntries) {
    if (!isRecord(e)) continue;
    const path = pickPath(e);
    if (!path || contentsByPath.has(path)) continue;
    const content = pickContent(e);
    if (content !== null) contentsByPath.set(path, unescapeDoubleEscaped(content));
  }
  const rawMods: unknown[] = Array.isArray(cp.modified_files) ? cp.modified_files : [];
  for (const e of rawMods) {
    if (!isRecord(e)) continue;
    const path = pickPath(e);
    if (!path || contentsByPath.has(path)) continue;
    const content = pickContent(e);
    if (content !== null) contentsByPath.set(path, unescapeDoubleEscaped(content));
  }
  // 2. lista canônica: união dos paths de files e modified_files, com a
  // ação e as versões normalizadas pela existência real do arquivo.
  type ModDraft = {
    path: string;
    action: 'create' | 'update' | 'delete';
    from_version: number;
    to_version: number;
    summary: string;
  };
  const canonical = new Map<string, ModDraft>();
  const upsertMod = (path: string, statedAction: unknown, summary: string): void => {
    if (canonical.has(path)) return;
    let action = normAction(statedAction, path);
    const exists = fileExists(path);
    if (action === 'create' && exists) action = 'update';
    if (action === 'update' && !exists) action = 'create';
    if (action === 'delete' && !exists) return;
    const from = action === 'create' ? 0 : (currentByPath.get(path)?.currentVersion ?? 0);
    canonical.set(path, { path, action, from_version: from, to_version: from + 1, summary });
  };
  for (const e of rawMods) {
    if (!isRecord(e)) continue;
    const path = pickPath(e);
    if (!path) continue;
    upsertMod(path, e.action, typeof e.summary === 'string' ? e.summary : '');
  }
  for (const path of contentsByPath.keys()) {
    const entry = rawFileEntries.find((e) => isRecord(e) && pickPath(e) === path);
    upsertMod(path, isRecord(entry) ? entry.action : undefined, '');
  }
  // 3. só ficam entradas com conteúdo (exceto delete) e dentro do teto.
  const finalMods = [...canonical.values()]
    .filter((m) => m.action === 'delete' || contentsByPath.has(m.path))
    .slice(0, MAX_MODIFIED_FILES);
  // Sem mudança (2026-12-10): o modelo pode devolver zero arquivos quando
  // os atuais já cumprem a tarefa (ex.: esqueleto já pronto) — antes, isso
  // rejeitava o turno e queimava tentativa e cota. Se já existe ao menos
  // um arquivo, o turno vira "sem alteração" e o harness decide sobre os
  // arquivos atuais (ele continua sendo o árbitro). Sem nenhum arquivo,
  // não há o que testar: rejeita como antes.
  const noChange = finalMods.length === 0;
  if (noChange && state.files.every((f) => f.isDeleted)) {
    return fail('Nenhum arquivo válido na resposta — todo arquivo precisa de path e content (o conteúdo completo).');
  }
  const validatedFiles: ValidatedCheckpoint['files'] = finalMods.map((m) => ({
    path: m.path,
    action: m.action,
    content: m.action === 'delete' ? '' : (contentsByPath.get(m.path) ?? ''),
  }));
  const totalContent = validatedFiles.reduce((n, f) => n + f.content.length, 0);
  if (totalContent > MAX_FILE_CONTENT_TOTAL) {
    return fail(`Os arquivos somam ${totalContent} caracteres (máximo ${MAX_FILE_CONTENT_TOTAL}).`);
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
  };
  return { ok: true, value: { payload, files: validatedFiles, noChange } };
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
  const { supabase, ownerId, state, agents, auto = false, assets = [] } = input;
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
  const contexts = buildLiveAgentContexts(agents, lastDispatchedById);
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
  const { system, user: userPrompt } = buildTurnPrompt(state, nextTask, opId, row.id, nextEpoch, assets);

  let result;
  try {
    result = await invoke(config, {
      system,
      messages: [{ role: 'user', content: userPrompt }],
      maxOutputTokens: MAX_TURN_OUTPUT_TOKENS,
      lowThinking: true,
      jsonSchema: TURN_JSON_SCHEMA,
    });
  } catch (error) {
    const code = errorCodeOf(error);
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
    });
    const is429 = error instanceof RateLimitError;
    const cooldownById = new Map<string, string>();
    if (is429) {
      const seconds = error.retryAfterSeconds ?? 60;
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
    const successorCtx = selectNextAvailableAgent(
      contexts,
      nextTask.requiredCapabilities,
      row.id,
      now
    );
    const successor = successorCtx ? agents.find((a) => a.id === successorCtx.id) : null;
    const synced = syncStateAgents(state, agents, new Map(), new Map(), cooldownById, now);
    const nextState: StudioProjectState = {
      ...state,
      agents: synced,
      leaseEpoch: nextEpoch,
      tasks: state.tasks.map((t) =>
        t.id === nextTask.id
          ? {
              ...t,
              status: successor ? ('assigned' as const) : ('pending' as const),
              assignedAgentId: successor?.id ?? null,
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
          eventType: is429 ? 'agent_429_handoff' : 'agent_failed_handoff',
          summary: is429
            ? `${row.displayName} caiu por limite (429). Bastão transferido para ${successor?.displayName ?? 'fila de espera'} (epoch ${nextEpoch}).`
            : `${row.displayName} falhou (${translateErrorCode(code)}). Bastão transferido para ${successor?.displayName ?? 'fila de espera'}.${persistent ? ` ${row.displayName} foi pausado automaticamente.` : ''}`,
          createdAt: nowIso,
        },
        ...state.events,
      ],
    };
    return {
      state: nextState,
      message: is429
        ? `${row.displayName} bateu no limite (429) e passou o bastão para ${successor?.displayName ?? 'a fila'}. Toque em Executar para continuar.`
        : `${row.displayName} falhou: ${translateErrorCode(code)}${detailSuffix}${persistent ? ' Ele foi pausado automaticamente — reative na aba APIs depois de resolver.' : ''} ${successor ? `${successor.displayName} assumiu — toque em Executar para continuar.` : 'Nenhum outro agente disponível.'}`,
      equipe: [
        {
          agentId: row.id,
          authorName: row.displayName,
          content: is429
            ? `${row.displayName} caiu por limite (429) na tarefa “${nextTask.title}” e passou o bastão para ${successor?.displayName ?? 'a fila de espera'}. Nada foi perdido.`
            : `${row.displayName} falhou na tarefa “${nextTask.title}”: ${translateErrorCode(code)}${detailSuffix}${persistent ? ' Ele foi pausado automaticamente.' : ''} ${successor ? `${successor.displayName} assume no próximo turno.` : 'Sem sucessor disponível.'}`,
          tag: 'bastao',
        },
      ],
      pedidos: null,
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
      errorCode: 'provider',
    });
    const attemptCount = nextTask.attemptCount + 1;
    const blocked = attemptCount >= nextTask.maxAttempts;
    const successorCtx = blocked
      ? null
      : selectNextAvailableAgent(contexts, nextTask.requiredCapabilities, row.id, now);
    const successor = successorCtx ? agents.find((a) => a.id === successorCtx.id) : null;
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
                : successor
                  ? ('assigned' as const)
                  : ('pending' as const),
              assignedAgentId: successor?.id ?? null,
              lastFailureSource: 'game_assertion' as const,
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
        : `Resposta inválida de ${row.displayName} (${validated.error}). ${successor ? `${successor.displayName} assume — toque em Executar para continuar.` : 'Sem outro agente disponível.'}`,
      equipe: [
        {
          agentId: row.id,
          authorName: row.displayName,
          content: `Resposta inválida de ${row.displayName} na tarefa “${nextTask.title}”: ${validated.error} ${successor ? `${successor.displayName} assume com a nota do antecessor.` : 'Sem sucessor.'}`,
          tag: 'risco',
        },
      ],
      pedidos: blocked
        ? `A tarefa “${nextTask.title}” travou após ${nextTask.maxAttempts} tentativas (respostas inválidas). Me diga como quer seguir — posso tentar outra abordagem ou simplificar a tarefa.`
        : null,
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
  const taskNumber = state.tasks.filter((t) => t.status !== 'pending').length + 1;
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
        ? { ...t, status: 'validating' as const, assignedAgentId: row.id }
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
