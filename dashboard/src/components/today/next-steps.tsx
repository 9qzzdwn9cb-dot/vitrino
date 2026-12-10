import Link from "next/link";
import { ArrowRight } from "lucide-react";

import type { NextStep } from "@/lib/today";

/** Ce qu'il faut faire avancer dans le pipeline (« 3 sites générés à relire »…). */
export function NextSteps({ steps }: { steps: NextStep[] }) {
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {steps.map((s) => (
        <li key={s.key} className="flex items-center gap-3 rounded-xl border bg-card p-3">
          {s.count > 0 && (
            <span className="font-heading text-2xl font-bold tabular-nums" aria-hidden>
              {s.count}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{s.label}</p>
            <p className="text-xs text-muted-foreground">{s.hint}</p>
          </div>
          <Link
            href={s.href}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border bg-background px-3 text-xs font-medium hover:bg-muted"
          >
            {s.cta}
            <ArrowRight className="size-3.5" aria-hidden />
            <span className="sr-only"> : {s.label}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
