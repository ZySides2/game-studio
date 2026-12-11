# Edge Functions — rotas de IA no Supabase (migração da Vercel)

Atualizado em 10/12/2026. Por que: a Vercel grátis mata cada chamada em
10s, e os modelos precisam de mais tempo (planejador, turno e Papo com
várias respostas batiam no teto). As Edge Functions do Supabase dão
**150s por chamada no plano grátis** (e 500 mil chamadas/mês). Nada
muda no produto — só onde o código de IA roda.

## Mapa rota → função

| Rota na Vercel (fica no lugar) | Função Supabase | Arquivo |
|---|---|---|
| `POST /api/pedidos` (planejador) | `planejar` | `supabase/functions/planejar/index.ts` |
| `POST /api/turn` (live, `run_next_turn`) | `turno` | `supabase/functions/turno/index.ts` |
| `POST /api/papo` | `papo` | `supabase/functions/papo/index.ts` |
| `POST /api/review` | `revisar` | `supabase/functions/revisar/index.ts` |
| `POST /api/agents/[id]/test` | `testar-chave` | `supabase/functions/testar-chave/index.ts` |

**Não migram** (ficam na Vercel): `/api/harness`, `/api/usage`,
`/api/projects`, `/api/agents` (CRUD), `/api/equipe` e o `GET` de
`/api/papo` e de `/api/pedidos` (só leem o histórico, não chamam modelo).
`/api/plan` é legado sem nenhum chamador em `src/` — não foi mexido.

Código compartilhado em `supabase/functions/_shared/` (cópias adaptadas
de `src/lib`): `adapters.ts`, `keys.ts`, `agents.ts`, `projects.ts`,
`chat-project.ts`, `chat-papo.ts`, `planner.ts`, `turn.ts`, `types.ts`,
`state-machine.ts`, mais `auth.ts`, `config.ts` e `http.ts` (novos).

## O que mudou nas cópias (só nas cópias — `src/` não foi alterado)

- Imports `@/...` viraram relativos; `process.env` virou `Deno.env.get`;
  nenhum import de `next/*`.
- **Orçamentos de tempo** (o motivo da migração): `invoke` com
  `timeoutMs` padrão de **120s** (era 8s); planejador com orçamento
  total de **~140s**, tentativas intermediárias de até **60s** e a última
  usando o resto (na Vercel eram ~9s/4s); Papo não começa outra resposta
  depois de **120s** (era 7s). O `review` no cliente mantém o limite de
  7s que já tinha.
- `turno` só roda o modo live (`run_next_turn`). Demo e simulações
  (`simulate_429`, `simulate_85_handoff`) continuam na rota da Vercel.
- `testar-chave` recebe o id do agente no corpo JSON (`{ agentId }`) —
  Edge Functions não têm parâmetro de rota como o Next.
- `runOnProjectEdge` (`_shared/projects.ts`) é o equivalente de
  `runOnProject` devolvendo objetos simples em vez de `NextResponse`.
- `decryptApiKey` virou `async` (WebCrypto é assíncrono).
- CORS em todas as respostas + preflight OPTIONS (`_shared/http.ts`),
  porque o navegador chama a origem do Supabase a partir do site na Vercel.

## Auth e segurança

- A função recebe o JWT do usuário no header `Authorization: Bearer`.
  `_shared/auth.ts` verifica o usuário com o cliente Supabase
  (`SUPABASE_URL` e `SUPABASE_ANON_KEY`, injetados automaticamente pelo
  Supabase nas Edge Functions) e checa `ALLOWED_EMAILS` igual ao
  `getUserClient` da Vercel — se falhar, 401. **RLS preservado**: as
  consultas usam o token do usuário.
- **Nenhum `service_role` em lugar nenhum**: verificado — o código atual
  não usa o cliente de serviço em `src/` (`createSupabaseServiceClient`
  não tem nenhum importador), e as funções seguem o mesmo padrão.
- `KEYS_ENCRYPTION_SECRET` é lido de `Deno.env` dentro da função. Se
  ausente, a função devolve erro claro (`secret_missing`, 503) sem expor
  nada. O formato cifrado é o mesmo da Vercel: `v1.` + base64
  (iv 12 bytes || tag 16 bytes || ciphertext), AES-256-GCM, portado para
  WebCrypto (`crypto.subtle`) — o layout dos bytes foi reordenado nos
  dois sentidos (WebCrypto devolve ct||tag, o Node devolve iv||tag||ct),
  então chaves já cadastradas continuam legíveis. Compatibilidade
  verificada nos dois sentidos (Deno→Node e Node→Deno) com chave de
  teste descartável em 10/12/2026.
- Nenhum segredo fica no repositório. Nunca cole chaves no chat.

## Cliente (navegador)

- `src/lib/ai-backend.ts`: `postAi(vercelPath, edgeFunction, body, {signal?})`
  escolhe o destino pela flag `NEXT_PUBLIC_AI_BACKEND` (`'vercel' | 'edge'`).
  No modo `edge`, a URL é derivada em runtime de
  `NEXT_PUBLIC_SUPABASE_URL` (`<url>/functions/v1/<nome>`, sem hardcode
  do project-ref) e o token vem da sessão do navegador
  (`createSupabaseBrowserClient().auth.getSession()`). Se a URL ou o
  token não estiver disponível, volta para a rota da Vercel em vez de
  quebrar a tela.
- Pontos de chamada reescritos: `PedidosChat` (pedidos → `planejar`,
  review → `revisar`), `PapoChat.send` (→ `papo`; o GET de recarregar
  continua na Vercel), `StudioDashboard.triggerTurn` (só o turno live
  com `projectId` → `turno`; demo/simulações ficam na Vercel),
  `ApisManager.testAgent` (→ `testar-chave`), `ProjectsHome.createNew`
  (fire-and-forget de pedidos → `planejar`).
- **Padrão é `'edge'`** (virada em 10/12/2026; antes era `'vercel'`).
  O padrão vive em `src/lib/ai-backend.ts` — para voltar, basta trocar
  o padrão lá e dar push; a Vercel redeploya sozinha. A variável
  `NEXT_PUBLIC_AI_BACKEND` ainda pode forçar `'vercel'`. As rotas da
  Vercel não foram apagadas.

## Segredos necessários (NOMES apenas — nunca valores)

- `KEYS_ENCRYPTION_SECRET` — **o mesmo valor já cadastrado na Vercel**
  (32 bytes em base64). É ele que decifra as chaves de API já salvas;
  um valor diferente tornaria todas ilegíveis.
- `ALLOWED_EMAILS` — mesma lista da Vercel (e-mails permitidos).
- `SUPABASE_URL` e `SUPABASE_ANON_KEY` — injetados automaticamente pelo
  Supabase nas Edge Functions; não precisam ser configurados.
- `STUDIO_RUNTIME_MODE` — opcional nas funções; se definido e diferente
  de `live`, a função `turno` recusa (400). O modo demo continua na
  Vercel de qualquer forma.

## Deploy (o que falta — NÃO foi feito neste passo)

Falta um token de acesso ao Supabase neste ambiente (não há CLI
instalada nem `config.toml`), então o deploy é um passo separado, no
computador com a CLI do Supabase logada:

```bash
# 1. Entrar no projeto (precisa do token de acesso do Supabase)
supabase login
supabase link --project-ref <project-ref do Supabase>

# 2. Segredos (NOMES — os valores vêm dos painéis da Vercel/Supabase)
supabase secrets set KEYS_ENCRYPTION_SECRET=<mesmo valor da Vercel>
supabase secrets set ALLOWED_EMAILS=<mesma lista da Vercel>

# 3. Publicar as 5 funções
supabase functions deploy planejar turno papo revisar testar-chave

# 4. Conferir
supabase functions list
```

## Virar a flag para 'edge' (só depois do deploy verificado)

1. Publicar as funções e os segredos (acima).
2. Testar uma função direto (ex.: Testar na aba APIs) com a flag ainda
   em `'vercel'` — não muda nada, só confirma que o site está íntegro.
3. Trocar o padrão em `src/lib/ai-backend.ts` para `'edge'` e dar push
   — a Vercel redeploya sozinha, sem mexer no painel. (A variável
   `NEXT_PUBLIC_AI_BACKEND` continua podendo forçar `'vercel'`.)
4. Validar no celular: Testar uma API na aba APIs; mandar um pedido no
   Pedidos (o plano deve aparecer sem o erro de 10s); um Papo com
   "Todos"; um turno. Se algo falhar, voltar o padrão para `vercel` e
   dar push — as rotas antigas continuam lá.

## Verificação feita neste passo (10/12/2026)

- `npm run typecheck` → exit 0. `npm run build` → exit 0.
- Deno 2.9.9 instalado via script oficial; `deno check` nas 5 funções
  → exit 0 (2 erros de tipo do TS estrito corrigidos: `Uint8Array<ArrayBuffer>`
  em `keys.ts` e spread de `ok` em `projects.ts`).
- `tsconfig.json` exclui `supabase/functions` (as funções são checadas
  pelo Deno, não pelo `tsc` do Next — o `Deno` global e os imports com
  extensão `.ts` não valem no tsconfig da Vercel).
- Compatibilidade do formato cifrado verificada nos dois sentidos
  (Deno→Node e Node→Deno) com chave de teste descartável.
- Deploy das funções **não** verificado (falta o token de acesso ao
  Supabase) — é o próximo passo, fora deste repositório.

## Atualização — assets no prompt do turno (10/12/2026)

- `turno` redeployada (v10): `_shared/turn.ts` agora recebe a lista de
  assets do projeto (`supabase/functions/_shared/assets.ts`, espelho de
  leitura de `src/lib/assets/`) e inclui a seção “Assets disponíveis” +
  a regra de uso no prompt. A rota Vercel (`POST /api/turn`) faz o mesmo
  via `src/lib/assets/store.ts` (o `LiveContext` ganhou `projectId`).

## Atualização — fluxo de Pedidos sem confirmação (10/12/2026)

- `planejar` e `revisar` redeployadas (v7). O planejador agora checa
  aprovação antes de planejar (`action: 'start_turn'`/`'no_tasks'`),
  planeja em paralelo nos 2 melhores agentes e funde os planos com
  dedupe por semelhança de título (`_shared/title-keys.ts`,
  `_shared/approval.ts` — espelhos de `src/lib/live/`). A revisão agora
  devolve ações concretas (`add`/`remove`/`merge`) e aplica direto nas
  tarefas. `turno` não mudou (não importa `planner.ts`) e segue em v10.
  Detalhes em `docs/05-roadmap-e-pendencias.md`.

## Atualização — turno formato v3 (11/12/2026)

- `turno` redeployada (v12): `_shared/turn.ts` agora trabalha com EDITS por anchor (nunca arquivos inteiros), prompt enxuto (só arquivos relevantes + mapa do índice), evidência por critério no "sem mudança", índice de arquivos (`project_file_index`, lido e sincronizado a cada turno), limites reais (`provider_limits`: teto de saída efetivo cabe no TPM conhecido; 413/429 aprendem o limite) e `retryable` na resposta para o retry automático do cliente. `_shared/adapters.ts` preserva o corpo do 429 na mensagem (aprendizado de limites) — por isso `papo` (v4), `revisar` (v8) e `testar-chave` (v4) também foram redeployadas. `GET /api/projects/[id]` devolve o índice junto do estado. Detalhes em `docs/05-roadmap-e-pendencias.md`.

## Atualização — Fase 1 "ESTABILIZAR O MOTOR" (11/12/2026)

- `turno` v13 → v18, `planejar` v7 → v10, `papo` v4 → v6, `revisar` v8 → v11, `testar-chave` v4 → v5, todas ACTIVE. Novos módulos em `_shared/` (espelhos de `src/lib/live/` e `src/lib/agents/`): `failure-class.ts` (qualidade × indisponibilidade, retry do mesmo agente), `capacity-rank.ts` (escada de agentes gratuitos por capacidade), `agents.ts` ganhou `applyCircuitBreaker` (2 falhas/60min → cooldown 30min) e `recordUsageEvent` com `errorDetail` (coluna `error_detail`, migração 007). `adapters.ts` envia `reasoning_effort: 'low'` ao Groq quando `lowThinking` e `parseRetryAfter` agora lê segundos, data HTTP e `retry-after-ms` (exportado para o dashboard). `http.ts`: `json()` aceita headers extras (a `turno` passa `Retry-After` quando há `retryable`). Detalhes em `docs/05-roadmap-e-pendencias.md`.

## Atualização — disjuntor + teto do planejador (11/12/2026)

- `turno` v18 → v20, `planejar` v10 → v12, `papo` v6 → v7, `revisar` v11 → v12, `testar-chave` v5 (sem mudança), todas ACTIVE. Novo módulo `_shared/limits.ts` (espelho de `src/lib/limits/store.ts`): `loadProviderLimit` mudou de `turn.ts` para lá (turno importa de lá nos dois lados). `agents.ts` ganhou `countableLastTwo`/`isRateLimitErrorCode` (falhas de taxa fora da contagem do disjuntor). `planner.ts` ganhou `effectivePlanOutputCap` (teto de saída TPM-aware, como o do turno). Detalhes em `docs/05-roadmap-e-pendencias.md`.
