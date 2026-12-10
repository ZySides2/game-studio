# Infraestrutura (sem segredos)

Atualizado em 10/12/2026 (Fases 1 e 2 do briefing v2 concluídas).

## GitHub
- Repositório: `ZySides2/game-studio`, branch `main`.
- O usuário **não** envia mais código pelo celular: o Aiden tem um token (fine-grained, só o repositório `game-studio`, Contents ler/escrever) e envia os commits pela API do GitHub. O push pelo git CLI não funciona com esse token; o envio usa o helper `push_via_api.py` (ver `custom-connectors/custom.github/CONNECTOR.md` na máquina do Aiden). A Vercel publica sozinha a cada push na `main`.

## Vercel
- Time/slug: `zy-sides2`.
- Projeto **de produção**: `game-studio-zuub` → https://game-studio-zuub.vercel.app
- Projeto **duplicado** `game-studio` (mesmo repositório, sem variáveis; pode ser apagado depois — está só poluindo deploys).
- Deploy automático a cada push na `main`.
- Variáveis de ambiente do projeto de produção (valores NÃO estão neste pacote):
  - `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` — lidas em `next.config.mjs` (`env`) e expostas ao navegador como `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`. (O usuário não conseguiu criar variáveis com prefixo `NEXT_PUBLIC_` na interface da Vercel; o código aceita os dois nomes.)
  - `ALLOWED_EMAILS` — e-mails autorizados (minúsculas, separados por vírgula).
  - `STUDIO_RUNTIME_MODE=demo` (trocar para `live` só quando houver chaves e o turno live estiver pronto, Fase 4).
  - `KEYS_ENCRYPTION_SECRET` — segredo de 32 bytes em base64 para cifrar as chaves de API cadastradas. Gerado em 10/12/2026 e entregue à usuária para cadastrar na Vercel (Fase 2); sem ele, o cadastro e o teste de chaves ficam desativados com aviso na tela. Se for perdido ou trocado, as chaves cadastradas deixam de funcionar.
- Chaves de provedores (Gemini/OpenAI/Anthropic): **ainda não cadastradas** — o cadastro acontece em `/apis`, depois que `KEYS_ENCRYPTION_SECRET` estiver na Vercel.

## Supabase
- Projeto criado (plano gratuito). Executados sem erro: `supabase/schema_v2.sql`, `supabase/rpcs_v2.sql` e `supabase/studio_projects.sql` (este último confirmado funcionando em 10/12/2026, depois de somar os GRANTs para `authenticated` — sem eles, o login funcionava mas a lista de projetos devolvia “permission denied for table studio_projects”).
- **Rodada pela usuária em 10/12/2026:** `supabase/migrations/002_v2.sql` (coluna `cover_data_url` + tabelas `ai_agents`, `usage_events`, `chat_messages`, com RLS e GRANTs). O site confirmou “Rodando perfeitamente”.
- Autenticação: e-mail + senha. Usuário criado **manualmente** no painel (Authentication → Users). O link/código por e-mail não é viável: desde 3/6/2026 projetos gratuitos novos não podem editar os templates de e-mail sem SMTP próprio, e o padrão manda só link (que quebra em navegadores embutidos do celular).
- Recomendado: desligar novos cadastros no painel.
- Chaves novas do Supabase: publishable (`sb_publishable_...`) e secret; as antigas anon/service_role não existem em projetos novos.
- Lição registrada: neste projeto Supabase novo, tabelas criadas por SQL **não** recebem permissão automática para o papel `authenticated`. Toda tabela nova precisa de `GRANT` explícito.

## Gemini (primeiro provedor sugerido)
Tem camada gratuita com limites por projeto (não por chave). O usuário foi orientado a criar a chave no Google AI Studio, mas **ainda não confirmou**. Antes de usar: conferir os nomes atuais dos modelos e os limites no painel do AI Studio. Cadastro de chaves chega na Fase 2.
