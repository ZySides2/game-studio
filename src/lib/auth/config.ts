/**
 * Regras de acesso do estúdio.
 *
 * O portão (login) fica ATIVO quando:
 *  - o Supabase está configurado (NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY), ou
 *  - o modo é "live" (nesse caso, sem Supabase o site fecha de vez).
 *
 * Só e-mails listados em ALLOWED_EMAILS (separados por vírgula) entram.
 * Lista vazia = ninguém entra (falha fechada).
 */
export function isGateActive(): boolean {
  const hasSupabase =
    !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const isLive = (process.env.STUDIO_RUNTIME_MODE ?? 'demo') === 'live';
  return hasSupabase || isLive;
}

export function isEmailAllowed(email?: string | null): boolean {
  if (!email) return false;
  const allowed = (process.env.ALLOWED_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return allowed.includes(email.trim().toLowerCase());
}
