/**
 * Regras de acesso do estúdio — cópia de `src/lib/auth/config.ts` para o Deno.
 *
 * Só e-mails listados em ALLOWED_EMAILS (segredo da Edge Function,
 * separados por vírgula) entram. Lista vazia = ninguém entra (falha fechada).
 */
export function isEmailAllowed(email?: string | null): boolean {
  if (!email) return false;
  const allowed = (Deno.env.get('ALLOWED_EMAILS') ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return allowed.includes(email.trim().toLowerCase());
}
