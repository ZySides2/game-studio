'use client';

import React, { useState } from 'react';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

export function AccountBar({ email }: { email: string }) {
  const [leaving, setLeaving] = useState(false);

  async function signOut() {
    setLeaving(true);
    const supabase = createSupabaseBrowserClient();
    await supabase?.auth.signOut();
    window.location.href = '/login';
  }

  return (
    <div className="flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-950 px-4 py-1.5 text-xs text-slate-400">
      <span className="truncate">{email}</span>
      <button
        onClick={signOut}
        disabled={leaving}
        className="shrink-0 rounded px-2 py-1 font-medium text-slate-300 hover:bg-slate-800 disabled:opacity-50"
      >
        {leaving ? 'Saindo...' : 'Sair'}
      </button>
    </div>
  );
}
