# Infraestrutura (sem segredos)

Atualizado em 10/12/2026 (Fases 1, 2, 3 e 4 do briefing v2 concluídas; + fluxo de Pedidos sem confirmação).

## GitHub
- Repositório: `ZySides2/game-studio`, branch `main`.
- O usuário **não** envia mais código pelo celular: o Aiden tem um token (fine-grained, só o repositório `game-studio`, Contents ler/escrever) e envia os commits pela API do GitHub. O push pelo git CLI não funciona com esse token; o envio usa o helper `push_via_api.py` (ver `custom-connectors/custom.github/CONNECTOR.md` na máquina do Aiden). **Atenção: o script só envia os arquivos do commit HEAD** — com vários commits locais sem push, só o último vai (e o reset apaga os demais do clone local; os objetos ficam no reflog). Regra: **um push por commit, ou squash de tudo num único commit antes de rodar o script**. A Vercel publica sozinha a cada push na `main`.

## Vercel
- Time/slug: `zy-sides2`.
- Projeto **de produção**: `game-studio-zuub` → https://game-studio-zuub.vercel.app
- Projeto **duplicado** `game-studio` (mesmo repositório, sem variáveis; pode ser apagado depois — está só poluindo deploys).
- Deploy automático a cada push na `main`.
- Variáveis de ambiente do projeto de produção (valores NÃO estão neste pacote):
  - `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` — lidas em `next.config.mjs` (`env`) e expostas ao navegador como `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`. (O usuário não conseguiu criar variáveis com prefixo `NEXT_PUBLIC_` na interface da Vercel; o código aceita os dois nomes.)
  - `ALLOWED_EMAILS` — e-mails autorizados (minúsculas, separados por vírgula).
  - `STUDIO_RUNTIME_MODE=demo` (trocar para `live` quando a Fase 4 estiver validada: o turno live já usa os agentes de `ai_agents` cadastrados e testados. Passo da usuária, no celular: Vercel → projeto `game-studio-zuub` → Settings → Environment Variables → `STUDIO_RUNTIME_MODE` = `live` → Save → Deployments → Redeploy. Sem agentes cadastrados, o modo live mostra um cartão pedindo para cadastrar a primeira API.)
  - `KEYS_ENCRYPTION_SECRET` — segredo de 32 bytes em base64 para cifrar as chaves de API cadastradas. Gerado em 10/12/2026 e entregue à usuária para cadastrar na Vercel (Fase 2); sem ele, o cadastro e o teste de chaves ficam desativados com aviso na tela. Se for perdido ou trocado, as chaves cadastradas deixam de funcionar.
- Chaves de provedores: cadastradas em `/apis` desde a Fase 2. Estado em 10/12/2026: **Groq (`openai/gpt-oss-120b`) validado** — teste retornou OK (primeiro agente funcionando de verdade); **Gemini (`gemini-3.7-flash`) cadastrado**, teste devolveu HTTP 503 “high demand” (sobrecarga temporária do Google, tentar de novo depois); **Claude (`claude-sonnet-5-5`) cadastrado**, mas a conta da Anthropic está sem créditos (HTTP 400 “credit balance is too low” — precisa comprar créditos em console.anthropic.com → Plans & Billing).

## Supabase
- Projeto criado (plano gratuito). Executados sem erro: `supabase/schema_v2.sql`, `supabase/rpcs_v2.sql` e `supabase/studio_projects.sql` (este último confirmado funcionando em 10/12/2026, depois de somar os GRANTs para `authenticated` — sem eles, o login funcionava mas a lista de projetos devolvia “permission denied for table studio_projects”).
- **Rodada pela usuária em 10/12/2026:** `supabase/migrations/002_v2.sql` (coluna `cover_data_url` + tabelas `ai_agents`, `usage_events`, `chat_messages`, com RLS e GRANTs). O site confirmou “Rodando perfeitamente”.
- **Aplicada em 10/12/2026 (via Management API):** `supabase/migrations/004_project_assets.sql` — bucket privado `game-assets` (10 MB/arquivo) + tabela `project_assets` + políticas em `storage.objects` (só o dono, só na pasta do próprio projeto). A Management API não tem endpoint de buckets: o bucket foi criado por SQL (`insert into storage.buckets`).
- **Aplicadas em 11/12/2026 (via Management API):** `supabase/migrations/005_project_file_index.sql` — tabela `project_file_index` (índice de arquivos do jogo: resumo, símbolos e dependências por arquivo; RLS + GRANTs) + backfill das 5 linhas do "Snake teste"; `supabase/migrations/006_provider_limits.sql` — tabela `provider_limits` (limites reais por provedor/modelo; RLS + GRANTs) + seed verificado: Groq gpt-oss-120b/20b e qwen3.8-27b (131.072 contexto, 65.536/16.384 saída máx., 8.000 TPM, 30 RPM, 1.000 RPD, 200.000 TPD) e OpenRouter :free (20 RPM, 50 RPD; TPM desconhecido).
- **Aplicada em 11/12/2026 (via Management API, Fase 1 item 4):** `supabase/migrations/007_error_detail.sql` — coluna `error_detail text` em `usage_events` (primeiros ~300 caracteres do corpo do erro do provedor). Coluna nova numa tabela que já tem GRANT para `authenticated` (002_v2.sql): grants são por tabela, nenhuma permissão nova foi necessária.
- Autenticação: e-mail + senha. Usuário criado **manualmente** no painel (Authentication → Users). O link/código por e-mail não é viável: desde 3/6/2026 projetos gratuitos novos não podem editar os templates de e-mail sem SMTP próprio, e o padrão manda só link (que quebra em navegadores embutidos do celular).
- Recomendado: desligar novos cadastros no painel.
- Chaves novas do Supabase: publishable (`sb_publishable_...`) e secret; as antigas anon/service_role não existem em projetos novos.
- Lição registrada: neste projeto Supabase novo, tabelas criadas por SQL **não** recebem permissão automática para o papel `authenticated`. Toda tabela nova precisa de `GRANT` explícito.

## Continuação automática (10/12/2026)
- O laço turno → harness → próximo turno é **client-side** (`StudioDashboard.tsx`): não há infra nova, cron, fila ou webhook. A página precisa ficar aberta — o teste do jogo roda no navegador dela.
- O laço começa por (1) início automático após um plano/aprovação no Pedidos (`handleStartBuild`), (2) botão “Começar a construir” na aba Pedidos, ou (3) turno manual + aprovação do harness — nunca ao só abrir a página.
- Única superfície nova: `POST /api/equipe` (mensagem de sistema na Equipe, só para a pausa dos 8 turnos) + o flag `auto: true` no corpo do turno (edge e Vercel) até `runLiveTurn`.
- O deploy segue o push normal na Vercel + redeploy da função `turno` quando algo em `supabase/functions/_shared/` muda (a função importa `_shared/turn.ts` e `_shared/chat-project.ts`). As funções `planejar` e `revisar` foram redeployadas (v7) no fluxo de Pedidos sem confirmação — `turno` não precisou (não importa `planner.ts`).

## Assets e download do jogo (10/12/2026)
- Bucket `game-assets` (privado) + tabela `project_assets`. Upload direto do navegador para o Storage (não passa pela Vercel); o Preview resolve `assets/...` para URLs assinadas de 1 h; o turno recebe a lista de assets no prompt; o zip do jogo é gerado no navegador com JSZip (dependência nova, ~14 KB gz).
- Função `turno` redeployada (v10) por causa da mudança em `supabase/functions/_shared/`.

## Provedores (estado em 10/12/2026)
- **Groq** (grátis, sem cartão): `openai/gpt-oss-120b` validado com OK em 10/12/2026 — primeiro agente funcionando. Grátis hoje: só `gpt-oss-120b`, `gpt-oss-20b` e `qwen/qwen3.8-27b` (Llama 3.3/4, Qwen3-32B e Kimi K2 saíram do grátis em ago/2026). Limites verificados nas docs oficiais em 11/12/2026 (tabela `provider_limits`): 30 req/min, 1.000 req/dia, 8.000 tokens/min e 200 mil tokens/dia por modelo; contexto 131.072; saída máx. 65.536 (gpt-oss) e 16.384 (Qwen3.8). O TPM 8000 foi confirmado pelo erro 413 real da tarefa 14.
- **Gemini** (camada gratuita, sem cartão e sem expiração; cotas por modelo no AI Studio): `gemini-3.7-flash` cadastrado; o teste de 10/12/2026 devolveu HTTP 503 “high demand” (sobrecarga temporária — tentar de novo). Modelos 2.5 aposentaram em 01/12/2026; o Flash atual é o da linha Gemini 3 (ver o nome exato no AI Studio).
- **Claude** (pago, sem camada gratuita): `claude-sonnet-5-5` cadastrado, mas a conta está sem créditos (HTTP 400 “credit balance is too low”). Sem comprar créditos, o agente não responde.
- **Mistral (pago — NÃO é mais grátis):** desde dez/2026 o modo Free não inclui uso da API; toda chamada devolve HTTP 402 (código 2314, "You need a subscription to access this API") até ativar pay-as-you-go com créditos pré-pagos ou assinar Pro/Team. A recomendação anterior (plano Experiment grátis) estava desatualizada. Modelo base: `mistral-small-latest`; maior: `mistral-large-latest`.
- **GitHub Models (ENCERRADO):** aposentado em 30/07/2026 — playground, catálogo, API e BYOK indisponíveis para todos. Preset removido do site em 10/12/2026.
- **Hugging Face (sem crédito grátis):** contas gratuitas não recebem mais crédito mensal desde 07/10/2026; o roteador exige créditos comprados ou PRO. Não recomendado.
- **Cerebras (só teste com cartão):** o plano grátis permanente acabou; hoje é um crédito único de US$ 5, exige cartão, expira em 30 dias. Não recomendado como grátis.
- **Outros presets grátis no site:** OpenRouter (modelos `:free`, 50 req/dia; bons para código: `qwen/qwen3-coder:free`; para planejamento: `deepseek/deepseek-r1-0528:free`), SambaNova (grátis, só 20 req/dia; `GLM-5.3` — o `DeepSeek-V3.1` foi aposentado em 03/11/2026 e a SambaNova indica o GLM-5.3 como substituto), NVIDIA NIM (endpoints grátis de avaliação, `meta/llama-3.3-70b-instruct`) e Cohere Trial (grátis, 1.000 chamadas/mês; `north-mini-code-1-0` para código).
