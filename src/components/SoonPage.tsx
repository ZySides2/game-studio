import type { LucideIcon } from 'lucide-react';
import { Sparkles } from 'lucide-react';

export function SoonPage({
  icon: Icon,
  title,
  subtitle,
  items,
  note,
}: {
  icon: LucideIcon;
  title: string;
  subtitle: string;
  items: string[];
  note?: string;
}) {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 px-4 pb-28 pt-6">
      <header>
        <h1 className="font-display text-2xl font-bold tracking-wide">{title}</h1>
        <p className="mt-1 text-sm text-muted">{subtitle}</p>
      </header>

      <section className="rounded-2xl border border-line bg-surface/80 p-5">
        <div className="flex items-center gap-2 text-neon-cyan">
          <Sparkles className="h-5 w-5" />
          <h2 className="text-base font-semibold">Em breve</h2>
        </div>
        <div className="mt-3 flex items-start gap-3 rounded-xl border border-line bg-elevated/60 p-4">
          <Icon className="mt-0.5 h-6 w-6 shrink-0 text-neon-magenta" />
          <ul className="flex flex-col gap-2 text-sm text-ink">
            {items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
        {note && <p className="mt-4 text-xs leading-relaxed text-muted">{note}</p>}
      </section>
    </main>
  );
}
