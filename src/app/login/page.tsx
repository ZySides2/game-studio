'use client';

import React, { useEffect, useState } from 'react';
import { Gamepad2 } from 'lucide-react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

function friendlyError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes('invalid login credentials')) {
    return 'E-mail ou senha incorretos.';
  }
  if (m.includes('rate limit') || m.includes('too many')) {
    return 'Muitas tentativas seguidas. Espere alguns minutos e tente de novo.';
  }
  if (m.includes('email not confirmed')) {
    return 'Esse usuário ainda não foi confirmado no Supabase.';
  }
  return message;
}

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noPermission, setNoPermission] = useState(false);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('erro') === 'sem_permissao') {
      setNoPermission(true);
    }
  }, []);

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const supabase = createSupabaseBrowserClient();
    if (!supabase) {
      setError('O login ainda não foi configurado neste site.');
      return;
    }
    setBusy(true);
    const { error: err } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (err) {
      setBusy(false);
      setError(friendlyError(err.message));
      return;
    }
    // Recarrega a página inteira para o servidor enxergar a sessão nova.
    window.location.href = '/';
  }

  async function signOutAndRetry() {
    const supabase = createSupabaseBrowserClient();
    await supabase?.auth.signOut();
    window.location.href = '/login';
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 px-5 py-10">
      <header className="flex flex-col items-center text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-neon-cyan to-neon-violet shadow-glow-violet">
          <Gamepad2 className="h-7 w-7 text-base" />
        </div>
        <p className="mt-4 font-display text-sm font-bold tracking-[0.3em] text-neon-cyan">
          MULTI-IA GAME STUDIO
        </p>
        <h1 className="mt-2 font-display text-2xl font-bold">Entrar no estúdio</h1>
        <p className="mt-1 text-sm text-muted">Use o e-mail e a senha cadastrados no Supabase.</p>
      </header>

      {noPermission && (
        <div className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm text-warn">
          Esse e-mail não tem permissão para usar este estúdio.{' '}
          <button onClick={signOutAndRetry} className="font-semibold underline">
            Sair e tentar outro
          </button>
        </div>
      )}

      <form
        onSubmit={signIn}
        className="flex flex-col gap-3 rounded-2xl border border-line bg-surface/80 p-5 shadow-glow"
      >
        <label htmlFor="email" className="text-sm font-medium text-ink">
          E-mail
        </label>
        <input
          id="email"
          type="email"
          inputMode="email"
          autoComplete="username"
          required
          value={email}
          onChange={(ev) => setEmail(ev.target.value)}
          className="rounded-lg border border-line bg-base px-3 py-3 text-base text-ink outline-none focus:border-neon-cyan"
        />

        <label htmlFor="password" className="mt-1 text-sm font-medium text-ink">
          Senha
        </label>
        <div className="flex gap-2">
          <input
            id="password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            required
            value={password}
            onChange={(ev) => setPassword(ev.target.value)}
            className="min-w-0 flex-1 rounded-lg border border-line bg-base px-3 py-3 text-base text-ink outline-none focus:border-neon-cyan"
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            className="shrink-0 rounded-lg border border-line px-3 text-sm text-muted hover:text-ink"
          >
            {showPassword ? 'Ocultar' : 'Mostrar'}
          </button>
        </div>

        <button
          type="submit"
          disabled={busy || !email || !password}
          className="mt-2 rounded-lg bg-gradient-to-r from-neon-cyan to-neon-violet px-4 py-3 text-base font-bold text-base active:scale-[0.98] disabled:opacity-50"
        >
          {busy ? 'Entrando...' : 'Entrar'}
        </button>
      </form>

      {error && <p className="text-sm text-danger">{error}</p>}
    </main>
  );
}
