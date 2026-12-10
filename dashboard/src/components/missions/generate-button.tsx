"use client";

import { useState, useTransition } from "react";

import { startGenerate, type MissionState } from "@/app/(app)/missions/actions";
import { Button } from "@/components/ui/button";
import { SELLABILITY_THRESHOLD } from "@/lib/hunter";

export function GenerateButton({ businessId, hasSite, score }: { businessId: string; hasSite: boolean; score: number | null }) {
  const [pending, startTransition] = useTransition();
  const [state, setState] = useState<MissionState>(null);
  const [confirming, setConfirming] = useState(false);
  const lowScore = score !== null && score < SELLABILITY_THRESHOLD;

  const run = (force: boolean) => {
    setConfirming(false);
    startTransition(async () => setState(await startGenerate(businessId, force)));
  };

  return (
    <div className="space-y-2">
      {confirming && score !== null ? (
        <div role="alertdialog" aria-label="Confirmer la génération" className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          <p>
            Score {score}/100 &lt; {SELLABILITY_THRESHOLD} : générer quand même ?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={pending} onClick={() => run(true)}>
              Générer quand même
            </Button>
            <Button variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>
              Annuler
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="outline" disabled={pending} onClick={() => (lowScore ? setConfirming(true) : run(false))}>
          {pending ? "Lancement…" : hasSite ? "Régénérer le site (Copywriter)" : "Générer le site (Copywriter)"}
        </Button>
      )}
      {state && (
        <p role="status" className={state.ok ? "text-sm text-emerald-700" : "text-sm text-destructive"}>
          {state.message}
        </p>
      )}
    </div>
  );
}
