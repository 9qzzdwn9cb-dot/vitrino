import { AGENT_ORDER, AGENT_THEME, type AgentName } from "@/lib/game";

interface AgentBreakdownProps {
  byAgent: Record<AgentName, number>;
  className?: string;
}

export function AgentBreakdown({ byAgent, className = "" }: AgentBreakdownProps) {
  // Vraie part de chaque agent dans le total (et non relative à l'agent qui dépense le plus).
  const totalCost = AGENT_ORDER.reduce((sum, a) => sum + (byAgent[a] ?? 0), 0);

  return (
    <div className={`space-y-3 ${className}`}>
      {AGENT_ORDER.map((agent) => {
        const theme = AGENT_THEME[agent];
        const cost = byAgent[agent] ?? 0;
        const percent = totalCost > 0 ? Math.max(0, Math.min(100, Math.round((cost / totalCost) * 100))) : 0;

        return (
          <div key={agent} className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-foreground">{theme.label}</span>
              <span className="font-sans text-muted-foreground">
                {cost.toLocaleString("fr-FR", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} $ · {percent} %
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${cost > 0 ? percent : 0}%`,
                  backgroundColor: theme.color,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
