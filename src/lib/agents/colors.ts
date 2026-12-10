/** Cor fixa por IA, usada igual em cards, chats e Uso (briefing, seção 9). */
export function agentColor(provider: string, displayName = ''): string {
  const p = provider.toLowerCase();
  if (p === 'anthropic') return '#ff9a3d';
  if (p === 'openai') return '#22e3a0';
  if (p === 'google') return '#6aa8ff';
  let hash = 0;
  const name = displayName || provider;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return `hsl(${hash % 360} 80% 60%)`;
}

export function agentInitial(displayName: string): string {
  return (displayName.trim().charAt(0) || '?').toUpperCase();
}
