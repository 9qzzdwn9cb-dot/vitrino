"use client";

import { useState, useTransition } from "react";

import { saveBudgetSettings } from "@/app/(app)/finances/budget-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseUsdAmount } from "@/lib/budget";

type Result = { ok: boolean; message: string } | null;

export function BudgetForm({ monthlyBudgetUsd, blockAtLimit }: { monthlyBudgetUsd: number; blockAtLimit: boolean }) {
  const [amount, setAmount] = useState(String(monthlyBudgetUsd).replace(".", ","));
  const [block, setBlock] = useState(blockAtLimit);
  const [result, setResult] = useState<Result>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const value = parseUsdAmount(amount);
    if (value === null) {
      setResult({ ok: false, message: "Montant invalide : entre 0,50 et 1 000 $, 2 décimales au plus." });
      return;
    }
    startTransition(async () => {
      setResult(await saveBudgetSettings({ monthlyBudgetUsd: value, blockAtLimit: block }));
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="budget-monthly">Budget mensuel ($)</Label>
        <Input
          id="budget-monthly"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="max-w-40"
          autoComplete="off"
        />
      </div>
      <div className="flex items-center gap-2">
        <input
          id="budget-block"
          type="checkbox"
          checked={block}
          onChange={(e) => setBlock(e.target.checked)}
          className="size-5 rounded border-input focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
        <Label htmlFor="budget-block">Bloquer les nouvelles missions à 100 %</Label>
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? "Enregistrement…" : "Enregistrer"}
      </Button>
      <p role="status" className={`text-sm ${result ? (result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-destructive") : "sr-only"}`}>
        {result?.message ?? ""}
      </p>
    </form>
  );
}
