import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        base: '#07080f',
        surface: '#0e1020',
        elevated: '#141733',
        line: '#1f2447',
        ink: '#e8ebff',
        muted: '#8a93c4',
        neon: {
          cyan: '#22e3ff',
          magenta: '#ff3df2',
          violet: '#8b5cf6',
        },
        success: '#a3ff12',
        warn: '#ffb020',
        danger: '#ff4d6d',
        agent: {
          claude: '#ff9a3d',
          gpt: '#22e3a0',
          gemini: '#6aa8ff',
        },
      },
      fontFamily: {
        display: ['var(--font-display)', 'system-ui', 'sans-serif'],
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
      boxShadow: {
        glow: '0 0 24px rgba(34, 227, 255, 0.18)',
        'glow-violet': '0 0 24px rgba(139, 92, 246, 0.25)',
      },
    },
  },
  plugins: [],
};

export default config;
