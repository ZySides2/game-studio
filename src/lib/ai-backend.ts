/**
 * Para onde vão as chamadas que usam IA: Vercel (rotas /api/*) ou
 * Supabase Edge Functions.
 *
 * A Vercel grátis mata cada chamada em 10s; as Edge Functions dão 150s
 * por chamada no plano grátis do Supabase. A virada é pela variável
 * `NEXT_PUBLIC_AI_BACKEND` ('vercel' | 'edge'), com padrão 'edge' —
 * as rotas da Vercel ficam no lugar como fallback e continuam funcionando.
 *
 * No modo 'edge', cada chamada vai para
 * `<NEXT_PUBLIC_SUPABASE_URL>/functions/v1/<função>` com o JWT do usuário
 * no header Authorization (o mesmo token da sessão do navegador). Se a
 * URL ou o token não estiver disponível, cai de volta para a Vercel em
 * vez de quebrar a tela.
 */
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export type AiBackend = 'vercel' | 'edge';

export const AI_BACKEND: AiBackend =
  process.env.NEXT_PUBLIC_AI_BACKEND === 'vercel' ? 'vercel' : 'edge';

export function isEdgeBackend(): boolean {
  return AI_BACKEND === 'edge';
}

function edgeFunctionUrl(name: string): string | null {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return null;
  return `${base.replace(/\/+$/, '')}/functions/v1/${name}`;
}

async function getEdgeAccessToken(): Promise<string | null> {
  try {
    const supabase = createSupabaseBrowserClient();
    if (!supabase) return null;
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

export interface PostAiOptions {
  signal?: AbortSignal;
}

/**
 * POST numa rota de IA, na Vercel ou na Edge Function equivalente.
 * `vercelPath` é o caminho /api/* atual; `edgeFunction` é o nome da
 * função em supabase/functions. Devolve a Response para o chamador ler
 * o JSON no mesmo formato dos dois lados.
 */
export async function postAi(
  vercelPath: string,
  edgeFunction: string,
  body: unknown,
  options?: PostAiOptions,
): Promise<Response> {
  if (isEdgeBackend()) {
    const url = edgeFunctionUrl(edgeFunction);
    const token = await getEdgeAccessToken();
    if (url && token) {
      return fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
        signal: options?.signal,
      });
    }
    console.warn(
      '[ai-backend] Edge indisponível (sem URL ou sessão); usando a rota da Vercel.',
    );
  }
  return fetch(vercelPath, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: options?.signal,
  });
}
