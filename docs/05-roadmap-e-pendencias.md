# Roadmap — próximos passos em ordem

Atualizado em 10/12/2026 (Fase 1 do briefing v2 concluída). O briefing v2 **substitui** este roadmap onde divergir; as fases abaixo são as do briefing, seção 10.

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

## Fase 2 — APIs [a fazer]
- Rodar `supabase/migrations/002_v2.sql` no SQL Editor (usuário, uma vez).
- Criar `KEYS_ENCRYPTION_SECRET` nas variáveis da Vercel (segredo de 32 bytes em base64).
- `/apis` completo: lista de agentes, formulário com presets (Anthropic, Google Gemini, compatíveis com OpenAI), botão Testar, limite diário, pausa geral.
- Refatorar `src/lib/providers/adapters.ts` (adaptadores `anthropic`, `google`, `openai_compatible`; erros tipados; gravar `usage_events` com tokens reais).
- Criptografia das chaves em `src/lib/crypto/keys.ts` (AES-256-GCM).
- Rotas: `GET/POST /api/agents`, `PATCH/DELETE /api/agents/[id]`, `POST /api/agents/[id]/test`.
- Validação: cadastra uma chave do Gemini (camada gratuita), toca em Testar e vê “OK”.

## Fase 3 — Papo e Uso [a fazer]
- `/papo` com IA real (escolha de quem responde ou “Todos”, máx. 3 por mensagem).
- `usage_events` gravando tokens reais; `/uso` completo (%, ranking, orçamento diário, erros 429, mini-gráfico de 7 dias).
- Rota `GET /api/usage?range=today|7d|30d|all`.
- Validação: conversa com a IA, abre Uso e vê os % mudarem.

## Fase 4 — Equipe e Pedidos de verdade [a fazer]
- Planejador (pedido → DAG de tarefas validado por schema; qualquer agente pode planejar).
- Turno live com agentes de `ai_agents`, resposta em JSON com checkpoint v2, validação e gravação.
- `POST /api/harness` (o servidor decide aprovar/reprovar; falha do jogo soma `attempt_count`, falha do harness soma `harnessFailureCount`, limite 2).
- Capa por screenshot do preview (`cover_data_url`).
- Chats Pedidos e Equipe de verdade; orçamento diário vindo de `usage_events`; passagem de bastão real. Só então `STUDIO_RUNTIME_MODE=live`.
- Validação: pede “faça um Pong simples”; acompanha no chat Equipe a divisão do trabalho; vê o preview funcionando e a capa aparecer.

## Itens do roadmap antigo (mapeados para as fases)
- Planejador → Fase 4.
- Turno live com um provedor (Gemini) → Fases 2 + 4.
- `/api/harness` → Fase 4.
- Atualizar `PRICING_PER_1M` e nomes de modelos → Fase 2 (não hardcodar nomes nem preços; conferir na documentação atual de cada provedor).
- Teste de fumaça de input mais forte no harness → Fase 4.
- Contagem regressiva e estado de “expediente” dos agentes na UI; orçamento por tarefa; limite de rodadas de debate → Fases 3–4.
- Migrar do JSON único para o schema relacional + RPCs com fencing token (`schema_v2.sql`, `rpcs_v2.sql`) se houver concorrência real → depois da Fase 4.
- Debate/coordenador temporário; Asset Pipeline de spritesheets com manifesto e aprovação visual; memória técnica por projeto → depois da Fase 4.
- Limpeza: apagar o projeto duplicado `game-studio` na Vercel; avaliar aposentar o repositório de dois nomes de variáveis → quando o usuário confirmar.

Critério de sucesso do Marco 1 (acordado entre as três IAs): **três modelos constroem um Pong alternando turnos após quedas forçadas**, sem perder trabalho.
