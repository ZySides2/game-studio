/**
 * Auth das Edge Functions: o navegador envia o JWT do usuário no header
 * `Authorization: Bearer <token>` e a função verifica o usuário com o
 * cliente Supabase — o mesmo token é usado em todas as consultas, então
 * o RLS continua valendo (cada usuário só vê as próprias linhas).
 *
 * `SUPABASE_URL` e `SUPABASE_ANON_KEY` são injetados automaticamente pelo
 * Supabase em toda Edge Function; não precisam ser configurados como
 * segredo. NUNCA use `service_role` aqui: o código da Vercel também não
 * usa (o cliente administrativo em `src/lib/supabase/server.ts` não tem
 * nenhum importador) — tudo passa pelo token do usuário.
 */
import { createClient, type SupabaseClient, type User } from 'https://esm.sh/@supabase/supabase-js@2';
import { isEmailAllowed } from './config.ts';

export interface EdgeUserCtx {
  supabase: SupabaseClient;
  user: User;
}

/**
 * Verifica o JWT e o e-mail permitido. Devolve o contexto ou null quando
 * não há login válido — o chamador responde 401. O e-mail é conferido
 * contra `ALLOWED_EMAILS` (segredo da função), igual ao `getUserClient`
 * da Vercel.
 */
export async function getEdgeUser(req: Request): Promise<EdgeUserCtx | null> {
  const url = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !anonKey) return null;
  const authHeader = req.headers.get('Authorization') ?? '';
  const supabase = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isEmailAllowed(user.email)) return null;
  return { supabase, user };
}
