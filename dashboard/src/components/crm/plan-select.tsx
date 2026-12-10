"use client";

import { useState, useTransition } from "react";

import { setPlan } from "@/app/(app)/commerces/[id]/plan-actions";
import { Label } from "@/components/ui/label";
import { PLAN_LABELS, PLANS, type Plan } from "@/lib/plan";

export function PlanSelect({ businessId, initial, available }: { businessId: string; initial: Plan | null; available: boolean }) {
  const [value, setValue] = useState<Plan | "">(initial ?? "");
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  function change(next: string) {
    const previous = value;
    const plan = PLANS.find((p) => p === next) ?? null;
    setValue(plan ?? "");
    startTransition(async () => {
      const res = await setPlan(businessId, plan);
      setMessage({ ok: res.ok, text: res.message });
      if (!res.ok) setValue(previous);
    });
  }

  return (
    <div className="space-y-2">
      <Label htmlFor="plan-select">Formule</Label>
      <select
        id="plan-select"
        value={value}
        disabled={!available || pending}
        onChange={(e) => change(e.target.value)}
        className="h-9 w-full max-w-xs rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-60"
      >
        <option value="">Non définie (traitée comme Essentiel)</option>
        {PLANS.map((p) => (
          <option key={p} value={p}>
            {PLAN_LABELS[p]}
          </option>
        ))}
      </select>
      {!available && (
        <p role="status" className="text-sm text-muted-foreground">
          Migration 010 à appliquer pour définir la formule.
        </p>
      )}
      {message && (
        <p role="status" className={message.ok ? "text-sm font-medium text-emerald-500" : "text-sm text-destructive"}>
          {message.text}
        </p>
      )}
    </div>
  );
}
