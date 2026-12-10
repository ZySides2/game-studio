import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient, type CookieOptions } from '@supabase/ssr';
import { isEmailAllowed, isGateActive } from '@/lib/auth/config';

export async function middleware(request: NextRequest) {
  if (!isGateActive()) return NextResponse.next();

  const path = request.nextUrl.pathname;
  const isApi = path.startsWith('/api/');
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Modo live sem Supabase configurado: fecha tudo em vez de deixar aberto.
  if (!supabaseUrl || !supabaseAnonKey) {
    return isApi
      ? NextResponse.json({ error: 'Login não configurado no servidor.' }, { status: 503 })
      : new NextResponse('Login não configurado no servidor.', { status: 503 });
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet: { name: string; value: string; options: CookieOptions }[]) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
      },
    },
  });

  // getUser() confere o token no servidor do Supabase (getSession() não confere).
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const allowed = !!user && isEmailAllowed(user.email);

  if (path === '/login') {
    if (allowed) return NextResponse.redirect(new URL('/', request.url));
    return response;
  }

  if (!allowed) {
    if (isApi) {
      return NextResponse.json(
        { error: user ? 'Este e-mail não tem permissão.' : 'Faça login para continuar.' },
        { status: user ? 403 : 401 }
      );
    }
    const loginUrl = new URL('/login', request.url);
    if (user) loginUrl.searchParams.set('erro', 'sem_permissao');
    return NextResponse.redirect(loginUrl);
  }

  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
