import { Badge } from "@/components/ui/badge";
import type { Level } from "@/lib/game";

interface XpBarProps {
  level: Level;
  xpRule?: string;
  className?: string;
  showBadge?: boolean;
}

export function XpBar({ level, xpRule, className = "", showBadge = true }: XpBarProps) {
  const percent = Math.max(0, Math.min(100, Math.round(level.progress * 100)));

  return (
    <div
      title={`${xpRule ? `${xpRule}. ` : ""}Total : ${level.xp} XP.`}
      className={`flex items-center gap-2 text-xs ${className}`}
      aria-label={`Niveau ${level.level}, ${level.xp - level.current} sur ${level.next - level.current} XP vers le niveau ${level.level + 1} (${percent} %)`}
    >
      {showBadge && (
        <Badge variant="outline" className="font-heading font-semibold text-[11px] px-1.5 py-0 shrink-0">
          Niv. {level.level}
        </Badge>
      )}
      <div className="flex flex-1 flex-col gap-0.5 min-w-[70px]">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{ width: `${percent}%`, backgroundColor: "var(--xp, #34d399)" }}
          />
        </div>
        <span className="text-[10px] text-muted-foreground font-sans">
          {level.xp - level.current} / {level.next - level.current} XP
        </span>
      </div>
    </div>
  );
}
