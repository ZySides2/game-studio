import { agentColor } from '@/lib/agents/colors';

export function AgentDot({
  displayName,
  provider,
  size = 16,
}: {
  displayName: string;
  provider: string;
  size?: number;
}) {
  return (
    <span
      title={displayName}
      aria-label={displayName}
      className="inline-block shrink-0 rounded-full ring-2 ring-base"
      style={{ backgroundColor: agentColor(provider, displayName), width: size, height: size }}
    />
  );
}
