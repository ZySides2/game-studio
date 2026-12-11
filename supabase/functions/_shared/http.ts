/**
 * Respostas HTTP das Edge Functions: JSON + CORS.
 *
 * O navegador chama as funções direto do site (origem Vercel), então
 * toda resposta precisa dos headers de CORS — e o preflight OPTIONS
 * precisa ser respondido sem passar pela lógica da função.
 */

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

/** Resposta JSON com os headers de CORS. */
export function json(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, 'content-type': 'application/json', ...extraHeaders },
  });
}

/** Erro JSON curto no mesmo formato das rotas da Vercel. */
export function jsonError(error: string, status = 500): Response {
  return json({ error }, status);
}

/** Responde o preflight OPTIONS. Devolve null quando não é preflight. */
export function handleOptions(req: Request): Response | null {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }
  return null;
}
