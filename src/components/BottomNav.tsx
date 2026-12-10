'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Gamepad2, BarChart3, KeyRound, MessagesSquare } from 'lucide-react';

const ITEMS = [
  { href: '/', label: 'Jogos', icon: Gamepad2, match: (p: string) => p === '/' || p.startsWith('/p/') },
  { href: '/uso', label: 'Uso', icon: BarChart3, match: (p: string) => p === '/uso' },
  { href: '/apis', label: 'APIs', icon: KeyRound, match: (p: string) => p === '/apis' },
  { href: '/papo', label: 'Papo', icon: MessagesSquare, match: (p: string) => p === '/papo' },
];

export function BottomNav() {
  const pathname = usePathname();
  if (pathname === '/login') return null;

  return (
    <nav
      aria-label="Navegação principal"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/90 backdrop-blur"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className="mx-auto grid max-w-2xl grid-cols-4">
        {ITEMS.map((item) => {
          const active = item.match(pathname);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 py-2 text-[11px] font-medium transition-colors ${
                active ? 'text-neon-cyan' : 'text-muted hover:text-ink'
              }`}
            >
              <Icon className="h-5 w-5" />
              {item.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
