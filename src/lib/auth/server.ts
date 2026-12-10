import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { isEmailAllowed, isGateActive } from '@/lib/auth/config';

/** E-mail do usuário logado (ou null). Uso em Server Components e rotas de API. */
export async function getCurrentUserEmail(): Promise<string | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;

  const cookieStore = await cookies();
  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll() {
        // Server Components não gravam cookies; o middleware renova a sessão.
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.email ?? null;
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
