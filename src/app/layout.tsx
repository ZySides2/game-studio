import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { BottomNav } from '@/components/BottomNav';
import './globals.css';

// Fontes locais (public/fonts): o build não depende mais do Google Fonts.
// Antes usávamos next/font/google e a Vercel falhou ao baixar as fontes
// (TypeError no loader: "Cannot read properties of null (reading '1')").
const display = localFont({
  src: [
    { path: '../../public/fonts/orbitron-latin.woff2', weight: '500', style: 'normal' },
    { path: '../../public/fonts/orbitron-latin.woff2', weight: '700', style: 'normal' },
    { path: '../../public/fonts/orbitron-latin.woff2', weight: '900', style: 'normal' },
  ],
  variable: '--font-display',
  display: 'swap',
});

const sans = localFont({
  src: [
    { path: '../../public/fonts/inter-latin.woff2', weight: '400', style: 'normal' },
    { path: '../../public/fonts/inter-latin.woff2', weight: '500', style: 'normal' },
    { path: '../../public/fonts/inter-latin.woff2', weight: '600', style: 'normal' },
    { path: '../../public/fonts/inter-latin.woff2', weight: '700', style: 'normal' },
  ],
  variable: '--font-sans',
  display: 'swap',
});

const mono = localFont({
  src: [
    { path: '../../public/fonts/jetbrains-mono-latin.woff2', weight: '400', style: 'normal' },
    { path: '../../public/fonts/jetbrains-mono-latin.woff2', weight: '500', style: 'normal' },
    { path: '../../public/fonts/jetbrains-mono-latin.woff2', weight: '600', style: 'normal' },
    { path: '../../public/fonts/jetbrains-mono-latin.woff2', weight: '700', style: 'normal' },
  ],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Multi-IA HTML Game Studio',
  description: 'Estúdio colaborativo multiagente para criação contínua de jogos HTML5',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={`${display.variable} ${sans.variable} ${mono.variable}`}>
      <body className="bg-base font-sans text-ink antialiased">
        {children}
        <BottomNav />
      </body>
    </html>
  );
}
