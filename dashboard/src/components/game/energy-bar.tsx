import { Zap } from "lucide-react";

import type { Energy } from "@/lib/game";

interface EnergyBarProps {
  energy: Energy | null;
  className?: string;
}

export function EnergyBar({ energy, className = "" }: EnergyBarProps) {
  if (!energy) {
    return (
      <div
        className={`inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground ${className}`}
        title="Backend arrêté"
      >
        <Zap className="size-3.5 shrink-0 text-muted-foreground/60" />
        <span className="text-[11px]">Budget ?</span>
      </div>
    );
  }

  const ratio = energy.ratio;
  const barColor =
    ratio > 0.5
      ? "bg-emerald-500"
      : ratio > 0.2
        ? "bg-amber-500"
        : "bg-rose-500";

  const percent = Math.max(0, Math.min(100, Math.round(ratio * 100)));
  const usd = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const remainingStr = `${usd.format(energy.remainingUsd)} $`;
  const budgetStr = `${usd.format(energy.budgetUsd)} $`;
  const fullText = `${remainingStr} / ${budgetStr}`;

  return (
    <div
      className={`inline-flex items-center gap-2 rounded-full border border-border/70 bg-card/70 px-2.5 py-1 text-xs shadow-xs ${className}`}
      title={`Budget IA : ${fullText} (${percent}%)`}
    >
      <Zap className="size-3.5 shrink-0 text-primary" />
      <span className="sr-only">Budget IA</span>
      <div className="h-1.5 w-10 sm:w-12 overflow-hidden rounded-full bg-secondary shrink-0">
        <div
          className={`h-full rounded-full transition-all duration-300 ${barColor}`}
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className="text-muted-foreground font-sans tabular-nums text-[11px] sm:text-xs">
        {remainingStr}
      </span>
    </div>
  );
}
