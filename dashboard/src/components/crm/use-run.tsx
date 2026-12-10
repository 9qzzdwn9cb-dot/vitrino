"use client";

import { useState, useTransition } from "react";

import type { ActionResult } from "@/app/(app)/actions";

/** Exécute une Server Action avec état d'attente et message de retour. */
export function useRun() {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);
  const run = (fn: () => Promise<ActionResult>, onOk?: () => void) =>
    startTransition(async () => {
      const r = await fn();
      setResult(r);
      if (r.ok) onOk?.();
    });
  return { pending, result, run };
}

export function ResultNote({ result }: { result: ActionResult | null }) {
  if (!result) return null;
  return (
    <p role="status" className={result.ok ? "text-sm text-emerald-600 dark:text-emerald-400" : "text-sm text-destructive"}>
      {result.ok ? "Fait : " : "Erreur : "}
      {result.message}
    </p>
  );
}
