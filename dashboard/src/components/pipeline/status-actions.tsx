"use client";

import { useState, useTransition } from "react";

import { changeStatus, type ActionResult } from "@/app/(app)/actions";
import { Button } from "@/components/ui/button";
import { TRANSITIONS, type TransitionName } from "@/lib/status";

const VARIANTS: Record<TransitionName, "default" | "outline" | "destructive"> = {
  validate: "default",
  unvalidate: "outline",
  discard: "destructive",
  restore: "outline",
  startTrial: "default",
  activate: "default",
  markPastDue: "outline",
  churn: "destructive",
};

const CONFIRM: Partial<Record<TransitionName, string>> = {
  validate: "Avez-vous relu le site (textes, avis, horaires, mentions légales) ?",
  discard: "Écarter ce prospect ? Le Hunter ne le reproposera plus.",
  startTrial: "Démarrer la semaine d'essai gratuite pour ce commerce ?",
  activate: "Le paiement est-il bien encaissé ? Le badge suivra la formule choisie ci-dessous.",
  markPastDue: "Le paiement a échoué ? Le site reste en ligne pendant les relances.",
  churn: "Résilier ? Le site sera mis HORS LIGNE immédiatement.",
};

export function StatusActions({ businessId, transitions }: { businessId: string; transitions: TransitionName[] }) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState<TransitionName | null>(null);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [lastAction, setLastAction] = useState<TransitionName | null>(null);

  if (transitions.length === 0) {
    return <p className="text-sm text-muted-foreground">Aucune action manuelle pour ce statut.</p>;
  }

  function run(name: TransitionName) {
    setConfirming(null);
    startTransition(async () => {
      const res = await changeStatus(businessId, name);
      setResult(res);
      setLastAction(name);
    });
  }

  return (
    <div className="space-y-3">
      {confirming ? (
        <div className="space-y-3 rounded-lg border p-3">
          <p className="text-sm">{CONFIRM[confirming]}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant={VARIANTS[confirming]} disabled={pending} onClick={() => run(confirming)}>
              Oui, {TRANSITIONS[confirming].label.toLowerCase()}
            </Button>
            <Button variant="ghost" onClick={() => setConfirming(null)}>
              Annuler
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {transitions.map((name) => (
            <Button
              key={name}
              variant={VARIANTS[name]}
              disabled={pending}
              onClick={() => (CONFIRM[name] ? setConfirming(name) : run(name))}
            >
              {TRANSITIONS[name].label}
            </Button>
          ))}
        </div>
      )}
      {result && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className={result.ok ? "text-sm text-emerald-500 font-medium" : "text-sm text-destructive"}>
            {result.message}
          </p>
          {result.ok && lastAction === "validate" && (
            <span className="vitro-pop inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-xs font-heading font-semibold text-foreground">
              ⚡ +20 XP Copywriter
            </span>
          )}
        </div>
      )}
    </div>
  );
}
