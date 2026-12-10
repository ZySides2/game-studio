# Arquitetura e estado atual do código

Atualizado em 10/12/2026 (Fases 1, 2 e 3 do briefing v2 concluídas).

Stack: Next.js 15 (App Router) + Tailwind + Supabase (Auth e Postgres) + Vercel. Next fixado em **15.1.11** (versões anteriores foram bloqueadas pela Vercel por vulnerabilidade, CVE-2025-66478).

## Mapa de pastas (resumo)
- `src/middleware.ts` — portão de login. Ativo quando o Supabase está configurado (ou em modo live). Só e-mails em `ALLOWED_EMAILS` entram. Em modo live sem Supabase, fecha tudo (503). Protege todas as rotas, incluindo `/uso`, `/apis` e `/papo`.
- `src/lib/auth/config.ts` — `isGateActive()`, `isEmailAllowed()`.
- `src/lib/auth/server.ts` — `getUserClient()` (cliente Supabase que age como o usuário, com RLS), `getCurrentUserEmail()`, `guardApi()` (segunda trava nas rotas).
- `src/app/layout.tsx` — fontes via `next/font/google` (Orbitron para títulos, Inter para corpo, JetBrains Mono para números/código) e `BottomNav` global (escondida no `/login`).
- `src/app/globals.css` — tokens de cor da identidade gamer (fundo `#07080f`, neon ciano/magenta/violeta) e fundo com gradiente radial + grade sutil. Respeita `prefers-reduced-motion`.
- `tailwind.config.ts` — extensão com as cores `base/surface/elevated/line/ink/muted`, `neon`, `success/warn/danger`, `agent` (Claude âmbar, GPT verde-água, Gemini azul) e as famílias `display/sans/mono`.
- `src/components/BottomNav.tsx` — barra inferior fixa (mobile first): Jogos · Uso · APIs · Papo. Área de toque de 56 px, `env(safe-area-inset-bottom)`.
- `src/components/SoonPage.tsx` — página genérica “em breve” da Fase 1 (hoje só usada onde ainda falta implementar; `/apis`, `/uso` e `/papo` já saíram dela).
- `src/components/AgentDot.tsx` + `src/lib/agents/colors.ts` — bolinha colorida por IA e cor por provedor (hash do nome para agentes personalizados).
- `src/app/login/page.tsx` — login por e-mail + senha (`signInWithPassword`), com o visual novo. Lógica intocada.
- `src/app/page.tsx` — biblioteca de jogos (ou dashboard demo se não houver Supabase).
- `src/components/ProjectsHome.tsx` — grade 2 colunas no celular (3 no desktop), card com capa ou placeholder gradiente com a inicial, nome, status, barra de progresso, última atividade e bolinhas das IAs que trabalharam. Botão flutuante “+ Novo jogo” com modal (nome + pedido + opção “Jogo de exemplo (Pong)”). Apagar com confirmação de dois toques.
- `src/app/p/[id]/page.tsx` — projeto salvo.
- `src/components/StudioDashboard.tsx` — página do jogo: cabeçalho com nome, custo da sessão e agente trabalhando agora (bolinha pulsante); abas Preview · Pedidos · Equipe · Tarefas · Arquivos. Pedidos e Equipe são “em breve” nesta fase. Sem tarefas, os controles de turno somem e aparece o aviso do planejador (Fase 4). A aba antiga de Checkpoints saiu da tela; os dados continuam no estado e o rollback continua funcionando.
- `src/components/GamePreviewSandbox.tsx` — preview no iframe isolado; o harness mede erros de console, canvas, frames e input simulado.
- `src/app/api/projects` (GET lista, POST cria; POST aceita `example: false`) e `.../[id]` (GET, DELETE).
- `src/app/api/agents` (GET lista com uso de hoje, POST cria) e `.../[id]` (PATCH edita, DELETE apaga) e `.../[id]/test` (POST testa com prompt mínimo, grava `usage_events` com `kind = 'teste'`, `maxDuration = 10`). Rotas de agentes nunca devolvem `api_key_enc`.
- `src/app/api/papo` (GET lista as últimas 50 mensagens do Papo; POST envia: escolhe quem responde — um agente ou “Todos” em rodízio, máx. 3 por mensagem, pulando cooldown — com contexto das últimas 20 mensagens e system prompt curto em pt-BR; grava `chat_messages` e `usage_events` com `kind = 'papo'` e tokens reais; em 429 grava `cooldown_until`; `maxDuration = 10`).
- `src/app/api/usage` (GET `?range=today|7d|30d|all`): totais, % e ranking por agente, orçamento diário, erros 429, mini-gráfico de 7 dias e “trabalhando agora” (último evento ok nos últimos 10 min). A conta vive em `src/lib/usage/stats.ts` (`getUsageStats`, usado pela rota e pela página).
- `src/lib/chat/store.ts` — acesso a `chat_messages` para o Papo global (`project_id` null, `channel` 'papo'): `listPapoMessages` (últimas 50, da mais antiga para a mais recente) e `insertPapoMessage`.
- `src/components/PapoChat.tsx` — bolhas com cor/avatar por IA (reaproveita `agentColor`), seletor de quem responde (Todos ou um agente), campo de texto fixo acima da barra inferior, estado vazio com link para `/apis` quando não há agentes.
- `src/components/UsoDashboard.tsx` — chips de período, totais (tokens, chamadas, custo), % por IA com alternância tokens/custo, ranking de quem trabalhou mais, orçamento diário por agente com status (disponível, aviso 85%, em cooldown com horário, esgotado), nº de erros 429 e mini-gráfico diário de tokens dos últimos 7 dias.
- `src/app/apis/page.tsx` — página servidora que carrega os agentes e o uso de hoje; `src/components/ApisManager.tsx` — lista, formulário com presets, botão Testar, pausar/retomar, apagar com dois toques e kill switch (pausar/retomar tudo).
- `src/lib/crypto/keys.ts` — AES-256-GCM com o segredo `KEYS_ENCRYPTION_SECRET` (32 bytes em base64, só variável de ambiente do servidor). Formato `v1.` + base64(iv || tag || texto). Sem o segredo, lança `KeysSecretMissingError` com mensagem amigável; nada quebra o build.
- `src/lib/agents/store.ts` — acesso a `ai_agents` e `usage_events` (selects com lista explícita de colunas, sem `api_key_enc`), `recordUsageEvent`, uso de hoje no fuso America/Sao_Paulo e `attachTodayUsage` (status: disponível, aviso 85%, esgotado, cooldown, pausado). `src/lib/agents/presets.ts` — presets que só pré-preenchem (Anthropic, Google Gemini, OpenAI, Groq, DeepSeek, OpenRouter, Mistral, xAI, Personalizado) com sugestões de modelo conferidas em 10/12/2026. `src/lib/agents/validate.ts` — validação dos formulários de agente.
- `src/app/api/turn/route.ts` — executa 1 turno. `src/app/api/rollback/route.ts` — desfaz o último turno.
- `src/lib/projects/store.ts` — acesso à tabela `studio_projects` e `runOnProject()` (carrega do banco, roda a operação, salva com controle de versão otimista; conflito → 409). `listProjects` devolve `coverDataUrl` e as IAs que trabalharam (tokens usados > 0); se a coluna `cover_data_url` ainda não existe (migração 002 pendente), volta ao select antigo para a biblioteca não quebrar. `createProject` aceita `example`: `true` cria o Pong de demonstração; `false` cria um estado vazio (`createEmptyProjectState`, em `src/lib/demo-seed.ts`) com o pedido guardado e nenhuma tarefa.
- `src/lib/state-machine/task-state-machine.ts` — regras puras: seleção justa de agente, 429, handoff a 85%, tentativas, estratégia obrigatória, lease + fencing token (`leaseEpoch`).
- `src/lib/providers/adapters.ts` — `invoke(agent, { system, messages, maxOutputTokens, jsonSchema? })` com três adaptadores (`anthropic`, `google`, `openai_compatible`) e erros tipados (`RateLimitError`, `AuthError`, `ModelNotFoundError`, `ProviderError`). **Sem preços nem nomes de modelo hardcodados.** A rota de turno live ainda usa as chaves antigas de variáveis de ambiente; a Fase 4 troca pelos agentes de `ai_agents`.
- `src/lib/demo-seed.ts` — estado inicial de demonstração (Pong em 3 fatias) e `createEmptyProjectState()` (jogo sem exemplo).
- `src/lib/harness/bundler.ts` — monta o jogo e roda no iframe isolado.
- `supabase/schema_v2.sql`, `supabase/rpcs_v2.sql` — schema relacional completo com RPCs (já executados no Supabase do usuário, **ainda não usados pelo código**).
- `supabase/studio_projects.sql` — tabela simples usada de fato hoje (um registro por projeto, estado inteiro em JSON). Inclui os GRANTs para `authenticated` (sem eles, o Supabase devolve “permission denied for table studio_projects”).
- `src/app/uso` e `src/app/papo` — páginas reais desde a Fase 3 (antes eram “em breve”): `/uso` usa `getUsageStats` e `UsoDashboard`; `/papo` usa `listPapoMessages` + `attachTodayUsage` e `PapoChat`. Pedidos e Equipe continuam “em breve” (Fase 4).
- `supabase/migrations/002_v2.sql` — migração da v2: coluna `cover_data_url` em `studio_projects` + tabelas `ai_agents`, `usage_events`, `chat_messages`, com RLS e GRANTs. Idempotente. **Rodada pela usuária no Supabase em 10/12/2026; o site confirmou “Rodando perfeitamente”.**
- `contracts/` — JSON Schema do checkpoint v2 e exemplo.

## Como a persistência funciona hoje (decisão provisória)
Cada projeto é UMA linha em `studio_projects` com o estado completo (`StudioProjectState`) em `jsonb`, mais `version` para controle otimista. O servidor **sempre** lê o estado do banco, nunca do navegador. RLS: o dono só vê/edita as próprias linhas. Isso foi escolhido por ser testável com o mínimo de peças; a migração para o schema relacional + RPCs com fencing token (`schema_v2.sql`) fica para quando houver concorrência real.

## Fluxo de um turno (demo)
1. Cliente chama `POST /api/turn` com `{ projectId, action }`.
2. Servidor carrega o projeto, escolhe a próxima tarefa elegível (dependências concluídas) e o agente (`selectNextAvailableAgent`: menor uso do orçamento, desempate por rodízio).
3. `simulate_429`: marca o agente em cooldown e passa o bastão (epoch +1). `simulate_85_handoff`: simula 85% do orçamento.
4. Caso normal: aplica o passo determinístico do Pong (arquivos + versões + checkpoint + evento), atualiza custos e tarefa.
5. `runOnProject` salva com `version`; se mudou em outra aba, devolve 409 e o cliente recarrega.

## Modo live (incompleto)
Com `STUDIO_RUNTIME_MODE=live`, `/api/turn` só chama o provedor e devolve a resposta bruta (`liveRawOutput`). **Não** valida contra o schema do checkpoint, **não** grava arquivos/checkpoint, **não** atualiza o estado. As tarefas do Pong estão **fixas no código** (`task-2-paddles`, `task-3-ball`): não existe planejador (previsto na Fase 4).

## Segurança
- Site privado por login; APIs exigem usuário permitido; chaves de provedores só em variáveis de ambiente do servidor; nunca no navegador.
- Chave do Supabase no cliente é a **publishable key** (pública por design). **Não** usar a secret/service role no app por enquanto.
- Chaves de APIs cadastradas são cifradas no servidor (AES-256-GCM, segredo `KEYS_ENCRYPTION_SECRET`) e **nenhuma rota devolve o campo cifrado ao navegador**. Se o segredo for perdido ou trocado, as chaves precisam ser recadastradas.
- O harness roda no mesmo contexto JS do jogo gerado por IA (um jogo malicioso poderia forjar aprovação). Aceitável para uso pessoal; não é fronteira de segurança.
