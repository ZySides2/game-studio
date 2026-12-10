import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { isEmailAllowed, isGateActive } from '@/lib/auth/config';

function createClientFromCookies(
  url: string,
  anonKey: string,
  cookieStore: Awaited<ReturnType<typeof cookies>>
) {
  return createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options)
          );
        } catch {
          // Server Components não gravam cookies; o middleware renova a sessão.
        }
      },
    },
  });
}

/** E-mail do usuário logado (ou null). Uso em Server Components e rotas de API. */
export async function getCurrentUserEmail(): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;

  const cookieStore = await cookies();
  const supabase = createClientFromCookies(url, anonKey, cookieStore);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.email ?? null;
}

/**
 * Cliente do Supabase que age COMO o usuário logado (as regras de segurança do banco
 * valem para ele). Devolve null se não houver login válido ou se o e-mail não for permitido.
 */
export async function getUserClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;

  const cookieStore = await cookies();
  const supabase = createClientFromCookies(url, anonKey, cookieStore);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isEmailAllowed(user.email)) return null;
  return { supabase, user };
}

/**
 * Segunda trava nas rotas de API (além do middleware).
 * Devolve uma resposta de erro se o acesso deve ser negado, ou null se pode seguir.
 */
export async function guardApi(): Promise<NextResponse | null> {
  if (!isGateActive()) return null;
  const email = await getCurrentUserEmail();
  if (!email) {
    return NextResponse.json({ error: 'Faça login para continuar.' }, { status: 401 });
  }
  if (!isEmailAllowed(email)) {
    return NextResponse.json({ error: 'Este e-mail não tem permissão.' }, { status: 403 });
  }
  return null;
}
