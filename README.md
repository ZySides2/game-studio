# Multi-IA HTML Game Studio — App Web (Mobile-First + Next.js + Supabase)

Projeto Next.js completo e pronto para rodar na nuvem (Vercel / GitHub Codespaces / StackBlitz — sem precisar de computador) ou localmente, já integrado com:

- **Interface Mobile-First:** Abas responsivas pensadas para usar no celular (`Preview & Testes`, `Tarefas & Turnos`, `Arquivos & Rollback`, `Checkpoints & Diário`).
- **Máquina de Estados v2 (`src/lib/state-machine/task-state-machine.ts`):** Com *lease*, *fencing token* (`leaseEpoch`), seleção justa por orçamento/ociosidade, limite de falhas do *harness* e `SideEffect` tipado.
- **Modo Simulação Integrado + APIs Reais (`src/app/api/turn/route.ts` e `src/lib/providers/adapters.ts`):** Permite testar o fluxo completo de 3 agentes (Gemini, Claude e GPT) construindo um jogo HTML passo a passo, simulando erro 429, passagem de bastão por 85% de orçamento, validação em `<iframe>` isolado e rollback compensatório.
- **Banco de Dados v2 (`supabase/schema_v2.sql` e `supabase/rpcs_v2.sql`):** Schema com RLS restritivo, tabela `operations` idempotente, `task_dependencies` anti-ciclo, `usage_ledger`, `harness_runs` e RPCs transacionais.

## Como rodar pelo celular (sem computador)

1. Suba este repositório no **GitHub** (ou importe direto no **Vercel** / **StackBlitz** / **GitHub Codespaces**).
2. Configure as variáveis de ambiente copiando `.env.example` para `.env.local` (no início, `STUDIO_RUNTIME_MODE=demo` já funciona imediatamente sem chaves).
3. Quando quiser ativar persistência real com login Google:
   - Crie um projeto gratuito no **Supabase**.
   - Rode `supabase/schema_v2.sql` e `supabase/rpcs_v2.sql` no SQL Editor do Supabase.
   - Habilite o provedor **Google** em Authentication -> Providers.
   - Preencha `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` e as chaves de API (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`).

## Handoff para Claude e GPT

- **Claude:** Implementar a persistência real nas rotas `/api/turn`, `/api/harness` e `/api/rollback` conectando `src/lib/supabase/server.ts` às RPCs de `supabase/rpcs_v2.sql`, além de conectar os adaptadores reais em `src/lib/providers/adapters.ts`.
- **GPT:** Revisar o protocolo `postMessage` + CSP do componente `src/components/GamePreviewSandbox.tsx` e os cenários de corrida em `/api/turn`.
