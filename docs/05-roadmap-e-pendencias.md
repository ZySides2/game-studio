# Roadmap — próximos passos em ordem

Atualizado em 10/12/2026 (Fases 1, 2, 3 e 4 do briefing v2 concluídas). O briefing v2 **substitui** este roadmap onde divergir; as fases abaixo são as do briefing, seção 10.

Legenda: [feito], [a fazer]

## Fase 1 — Casca, visual e biblioteca de jogos [feito]
- Tokens de cor e fontes da identidade gamer (`globals.css` + Tailwind + `next/font/google`).
- Barra inferior de navegação: Jogos · Uso · APIs · Papo. Rotas `/uso`, `/apis` e `/papo` existem como páginas “em breve”.
- `/` vira a biblioteca de jogos: grade 2 colunas no celular, card com capa (ou placeholder gradiente com a inicial), nome, status, barra de progresso, última atividade e bolinhas das IAs que trabalharam.
- Botão flutuante “+ Novo jogo”: nome + pedido inicial + opção “Jogo de exemplo (Pong)”. Apagar jogo com confirmação de dois toques.
- Página do jogo `/p/[id]` com abas Preview · Pedidos · Equipe · Tarefas · Arquivos; Pedidos e Equipe são “em breve”. Cabeçalho com nome, custo da sessão e agente trabalhando agora.
- Login com o mesmo visual (lógica intocada).
- Migração `supabase/migrations/002_v2.sql` criada (coluna `cover_data_url` + tabelas `ai_agents`, `usage_events`, `chat_messages`, RLS + GRANTs). **Pendente: o usuário precisa rodá-la no SQL Editor do Supabase.**
- Documentos 03, 04 e 05 atualizados e copiados para `docs/` no repositório.
- Validação: abrir o site, ver a grade, criar 2 jogos, entrar e sair de cada um sem perder nada. Typecheck e build passam localmente.

## Fase 2 — APIs [feito]
- Migração `supabase/migrations/002_v2.sql` rodada pela usuária no SQL Editor (10/12/2026).
- `KEYS_ENCRYPTION_SECRET` gerado (32 bytes em base64) e entregue à usuária para cadastrar na Vercel.
- `/apis` completo: lista de agentes (nome, provedor, modelo, …last4, ativo/inativo, uso de hoje em % do limite, status), formulário com presets (Anthropic, Google Gemini, OpenAI, Groq, DeepSeek, OpenRouter, Mistral, xAI, Personalizado), botão Testar, editar, apagar com dois toques, pausar/retomar e kill switch (pausar/retomar tudo).
- Refatorado `src/lib/providers/adapters.ts` (adaptadores `anthropic`, `google`, `openai_compatible`; erros tipados; sem preços nem modelos hardcodados).
- Criptografia das chaves em `src/lib/crypto/keys.ts` (AES-256-GCM); nenhuma rota devolve `api_key_enc`.
- Rotas: `GET/POST /api/agents`, `PATCH/DELETE /api/agents/[id]`, `POST /api/agents/[id]/test` (`maxDuration = 10`, limite do plano Hobby da Vercel).
- `usage_events` grava tokens reais em todo teste (sucesso e falha); em 429, grava `cooldown_until` no agente.
- Validação: cadastra uma chave do Gemini (camada gratuita), toca em Testar e vê “OK”. Typecheck e build passam localmente.

## Fase 3 — Papo e Uso [feito]
- `/papo` com IA real: escolha de quem responde (um agente ou “Todos”, máx. 3 por mensagem, pulando cooldown), contexto das últimas 20 mensagens, system prompt curto em pt-BR, bolhas com cor/avatar por IA, campo fixo, estado vazio com link para `/apis`.
- Rotas `GET/POST /api/papo` (`maxDuration = 10`); `usage_events` grava tokens reais com `kind = 'papo'` (sucesso e falha); em 429, grava `cooldown_until` no agente.
- `/uso` completo: rota `GET /api/usage?range=today|7d|30d|all` (conta em `src/lib/usage/stats.ts`, usada pela rota e pela página), chips de período, % por tokens (alternância para custo), ranking, orçamento diário com status, erros 429, mini-gráfico de 7 dias, “trabalhando agora” (último evento ok nos últimos 10 min).
- Validação: conversa com a IA, abre Uso e vê os % mudarem. Typecheck e build passam localmente.

## Fase 4 — Equipe e Pedidos de verdade [feito]
- Planejador (`src/lib/live/planner.ts` + `POST /api/plan` e `POST /api/pedidos`): pedido → DAG de tarefas validado por schema (fatias verticais jogáveis, `depends_on`, `interface_contract`, critérios de aceitação, ≤ ~200 linhas por tarefa); qualquer agente pode planejar; resumo no chat de Pedidos.
- Turno live com agentes de `ai_agents` (`src/lib/live/turn.ts` + `POST /api/turn`): resposta em JSON com checkpoint v2, validação por schema e `from_version`, gravação via `runOnProject`, `usage_events` com `kind = 'turno'` e tokens reais; 429 grava `cooldown_until` e passa o bastão com a nota do antecessor.
- `POST /api/harness` (`src/lib/live/harness.ts`): o servidor decide aprovar/reprovar; falha do jogo soma `attempt_count` (2ª exige outra estratégia, 3ª pausa e chama a usuária), falha do harness soma `harnessFailureCount` (limite 2, sem punir o agente).
- Capa por screenshot do preview (`cover_data_url`, JPEG 320×180, < 60 KB) enviada junto do relatório do harness.
- Chats Pedidos e Equipe de verdade (`PedidosChat`, `EquipeChat`); orçamento diário vindo de `usage_events`; passagem de bastão real. **Nenhuma migração nova**: `chat_messages` e `usage_events` já cobriam os canais/kinds da Fase 4.
- **Pendente para ligar o live:** trocar `STUDIO_RUNTIME_MODE` para `live` no projeto `game-studio-zuub` na Vercel e republicar (passo da usuária; ver docs/04). **Feito pela usuária em 10/12/2026** (banner do jogo confirma o modo live).
- **Pendente (opcional, fora do núcleo):** rodada de revisão/debate (seção 7 do briefing: outro agente lista 3 riscos, máx. 2 rodadas). Não implementada na Fase 4 para não arriscar o núcleo; o checkpoint já traz `risks` (máx. 3) e a Equipe já mostra os riscos de cada turno.
- Validação: pede “faça um Pong simples”; acompanha no chat Equipe a divisão do trabalho; vê o preview funcionando e a capa aparecer. Typecheck e build passam localmente.

## Correções pós-Fase 4 (10/12/2026)
- **Build sem Google Fonts:** o redeploy na Vercel falhou em `next/font/google` (o loader não baixou o CSS do Google Fonts). Fontes Orbitron/Inter/JetBrains Mono agora em `public/fonts` com `next/font/local` — visual idêntico, build determinístico.
- **Pedido inicial dispara o planejador:** criar um jogo com pedido não fazia nada (o texto só virava a descrição). Agora a criação dispara `POST /api/pedidos` sozinha.
- **Failover do planejador + pausa automática:** o planejador escolhia um só agente e desistia no primeiro erro — com todos em 0% do dia, o Claude (saldo zero) era sempre o primeiro e todo pedido morria com “Sem créditos”. Agora tenta até 3 agentes em ordem (guarda de tempo p/ o limite de 10s) e só falha se todos caírem, listando cada tentativa. Erro persistente (sem créditos, chave inválida, modelo inexistente) pausa o agente automaticamente (reativável na aba APIs); o turno ganha a mesma pausa automática (o bastão para o sucessor já existia).
- **Planejador rejeitando plano frouxo (14:07, epoch #1):** o pedido falhou — Openrouter estourou o tempo e o Groq 20b teve o plano rejeitado por inteiro porque UMA tarefa veio sem critérios de aceitação válidos. Causas: validatePlan era tudo-ou-nada (qualquer campo frouxo descartava o plano); e a ordem por menor % punha quem só falha (0% para sempre) sempre em primeiro, deixando o Groq 120b (que já planejou 2x) por último ou fora das 3 tentativas. Fixes (commit 77b6258, deploy OK nos dois projetos verificado 14:24): validação normaliza o que dá para salvar (critérios filtrados com padrão, contrato padrão, depends_on inválido descartado, descrição vira o título; só o título é inegociável) e prompt pede 1 frase curta por campo; ranking tenta primeiro quem já entregou hoje.
- **Interface — trabalho visível, equipe de verdade, debate (13:36, pedido da usuária):** (1) a página do jogo não recarregava após o plano — tarefas criadas não apareciam ("Nenhuma tarefa ainda", Tarefas 0/0) e a faixa de agentes mostrava um instantâneo velho; agora `PedidosChat` avisa a página (`onPlanDone`) e ela recarrega o projeto. (2) A faixa de agentes saiu da página do jogo (poluía e mostrava IAs que não estavam trabalhando); a lista viva de quem está realmente no projeto foi para o topo da aba Equipe (dados de `/api/agents`, com status em pt-BR e link p/ APIs). (3) Indicador de trabalho: o cabeçalho mostra "Planejando…", "Outra IA revisando o plano…" e "Executando turno…" enquanto algo roda, em vez de "Ninguém trabalhando agora". (4) "sessão" virou "do projeto" com explicação (custo total das APIs no projeto, em dólares). (5) Rodada de revisão: `POST /api/review` — após cada plano, OUTRA IA revisa e posta riscos/perguntas na Equipe (tag `revisao`, `usage_events` kind `revisao`); consultiva, não muda as tarefas. O Papo também ganhou rodízio (quem menos trabalhou hoje responde primeiro) e pausa automática de agente quebrado.

## Migração das rotas de IA para Supabase Edge Functions (10/12/2026)

- **Motivo:** a Vercel grátis mata cada chamada em 10s e os modelos batiam no teto (planejador, turno e Papo). As Edge Functions dão 150s por chamada no plano grátis.
- **Feito:** 5 funções em `supabase/functions/` (`planejar`, `turno`, `papo`, `revisar`, `testar-chave`) + `_shared/` com cópias adaptadas de `src/lib`; cliente em `src/lib/ai-backend.ts` atrás da flag `NEXT_PUBLIC_AI_BACKEND` (padrão `'edge'` desde a virada em 10/12/2026). Detalhes em `docs/06-edge-functions.md`.
- **Pendente:** publicar as funções e configurar os segredos (`supabase functions deploy...` + `supabase secrets set...`) — precisa de um token de acesso ao Supabase, que não existe neste ambiente. Só depois, com o deploy verificado, a flag vira `'edge'` na Vercel. As rotas antigas continuam no lugar como fallback.
- **Correção do turno que nunca criava código (10/12/2026):** o Groq 120b devolvia o checkpoint sem `approach_strategy` e o validador descartava o turno inteiro. O prompt do turno agora soletra cada campo do checkpoint com exemplo; `validateCheckpoint` normaliza os campos frouxos (estratégia vira a descrição da tarefa, listas viram arrays, `risks` vira `[]`); o erro do provedor agora aparece na mensagem da Equipe; o planejador não repete tarefas existentes nem com outro nome; `callOpenAiCompatible` usa `response_format: json_schema` (strict:false) nos modelos Groq gpt-oss/qwen3.8. Migration `003_revisao_usage_kind.sql` inclui `'revisao'` no CHECK de `usage_events.kind` (aplicada via API).
- **Segunda rodada da mesma correção (10/12/2026):** o `approach_strategy` passou, mas o validador seguinte rejeitou o turno porque os arquivos vinham sem `path`/`content` — o schema exige `content` até para `delete`, o exemplo de `modified_files` não tem `content` e o modelo confunde as duas listas (ou usa `filename`/`code`). `validateCheckpoint` agora normaliza arquivos: apelidos (`filename`/`name` para path, `code`/`contents` para content), conteúdo embutido em `modified_files` é colhido, `files` pode vir como mapa, ação inferida da existência do arquivo, `from_version`/`to_version` corrigidos pelo estado real, `create` em arquivo existente vira `update` (e vice-versa), entradas sem conteúdo são descartadas e `modified_files` é sintetizado quando falta; só rejeita quando resta ZERO arquivo válido. O status do modelo deixou de rejeitar (o payload salvo é sempre `ready_for_validation`, como o harness exige). Reset de `attemptCount` da tarefa "Project Skeleton" (jogo "Snake teste") para 0 via API.
- **Terceira rodada — conteúdo com escape duplicado (10/12/2026, 18:18):** o turno passou a validar, mas os arquivos foram salvos com `\n` e `\"` LITERAIS (barra + n, barra + aspas) em vez de quebras de linha e aspas — `src/main.js` tinha 56 caracteres e 0 quebras reais. O harness reprovou com razão: `Uncaught SyntaxError: Invalid or unexpected token` (checkpoint `cp-19f33843`, `failure_source=game_runtime`). Causa: o modelo devolve o conteúdo como JSON dentro de JSON (escapa duas vezes). O código parseia uma única vez (`extractJson` faz um `JSON.parse` só; o adapter só parseia o envelope do provedor) e grava o conteúdo verbatim — não há segundo parse nosso. Gatilho provável na origem: o exemplo de `files` no prompt do turno era escrito numa template literal com `\n` real dentro do valor JSON (JSON inválido no exemplo), e o modelo "corrigia" escapando o escape. Correções: (1) o exemplo do prompt agora mostra `\\n` (o modelo vê `\n` literal, que é o escape JSON correto) e diz explicitamente para nunca escrever `\\n`; (2) rede de segurança em `validateCheckpoint`: se o conteúdo não tem NENHUMA quebra de linha real e tem ao menos um `\n` literal, desfaz o escape em uma única passagem (`\n`→quebra, `\t`→tab, `\r`→retorno, `\"`→aspas, `\\`→barra). **Ressalva:** JS minificado em uma linha só, com `"\n"` dentro de strings, seria corrompido por essa heurística — aceitável porque o harness é a segunda barreira e reprova o que quebrar. Reset de `attemptCount` da tarefa "Project Skeleton" para 0 via API (de novo).

## Itens do roadmap antigo (mapeados para as fases)
- Planejador → Fase 4.
- Turno live com um provedor (Gemini) → Fases 2 + 4.
- `/api/harness` → Fase 4.
- Atualizar `PRICING_PER_1M` e nomes de modelos → Fase 2 (não hardcodar nomes nem preços; conferir na documentação atual de cada provedor).
- Teste de fumaça de input mais forte no harness → Fase 4 (estado `__GAME_DEBUG__` + pixels após teclas, com veto só quando os critérios da tarefa exigem input).
- Contagem regressiva e estado de “expediente” dos agentes na UI; orçamento por tarefa; limite de rodadas de debate → Fases 3–4 (debate registrado como pendente opcional na Fase 4; o resto continua pendente).
- Migrar do JSON único para o schema relacional + RPCs com fencing token (`schema_v2.sql`, `rpcs_v2.sql`) se houver concorrência real → depois da Fase 4.
- Debate/coordenador temporário; Asset Pipeline de spritesheets com manifesto e aprovação visual; memória técnica por projeto → depois da Fase 4.
- Limpeza: apagar o projeto duplicado `game-studio` na Vercel; avaliar aposentar o repositório de dois nomes de variáveis → quando o usuário confirmar.

Critério de sucesso do Marco 1 (acordado entre as três IAs): **três modelos constroem um Pong alternando turnos após quedas forçadas**, sem perder trabalho.
