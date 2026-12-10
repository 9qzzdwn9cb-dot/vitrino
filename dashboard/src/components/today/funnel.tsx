import { percent } from "@/components/today/format";
import { FUNNEL_DAYS, type FunnelStep } from "@/lib/today";

export function Funnel({ steps }: { steps: FunnelStep[] }) {
  const max = steps[0]?.count ?? 0;

  let worst: { fromLabel: string; to: FunnelStep; rate: number } | null = null;
  for (const step of steps) {
    const rate = step.rateFromPrevious;
    if (rate === null || !step.baseLabel || (step.baseCount ?? 0) < 1) continue;
    if (!worst || rate < worst.rate) worst = { fromLabel: step.baseLabel, to: step, rate };
  }

  return (
    <div>
      <ul className="space-y-2.5">
        {steps.map((s, i) => {
          const width = max > 0 ? Math.max(s.count > 0 ? 1 : 0, (s.count / max) * 100) : 0;
          const share = s.rateFromPrevious !== null && s.baseLabel ? ` (${percent(s.rateFromPrevious)} des ${s.baseLabel.toLowerCase()})` : "";
          const aria = `${s.label} : ${s.count}${i > 0 ? share : ""}`;
          return (
            <li key={s.key} className="grid grid-cols-[minmax(0,7.5rem)_1fr_auto] items-center gap-x-3 text-sm sm:grid-cols-[9rem_1fr_auto]">
              <span className="truncate">{s.label}</span>
              <div className="h-3 overflow-hidden rounded-[4px] bg-muted" role="img" aria-label={aria} title={aria}>
                <div className="h-full rounded-[4px] bg-primary" style={{ width: `${width}%` }} />
              </div>
              <span className="flex w-20 items-baseline justify-end gap-1.5 tabular-nums">
                <span className="font-semibold">{s.count}</span>
                <span className="text-xs text-muted-foreground">{s.rateFromPrevious === null ? "—" : percent(s.rateFromPrevious)}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="mt-3 text-sm text-muted-foreground">
        {worst
          ? `Le plus gros décrochage : ${worst.fromLabel} → ${worst.to.label} (${percent(worst.rate)}).`
          : `Pas encore assez de données sur ${FUNNEL_DAYS} jours.`}
      </p>
    </div>
  );
}
