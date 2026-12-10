"use client";

import { useSyncExternalStore } from "react";

import { openingStatus, parisNow, type OpeningState, type Slot } from "@/lib/opening-hours";

const DOT: Record<OpeningState, string> = {
  open: "bg-emerald-500",
  "closing-soon": "bg-amber-500",
  closed: "bg-neutral-400",
};

function subscribe(onChange: () => void) {
  const timer = setInterval(onChange, 60_000);
  return () => clearInterval(timer);
}

/** Minute courante (stable entre deux rendus d'une même minute). */
const getMinute = (): number | null => Math.floor(Date.now() / 60_000);
/** Rien au rendu serveur : la pastille dépend de l'heure du visiteur, jamais du cache. */
const getServerMinute = (): number | null => null;

/**
 * Pastille « Ouvert · Ferme à 19h30 ». Calculée côté navigateur (heure de Paris),
 * mise à jour chaque minute. Hauteur réservée pour éviter tout décalage de mise en page.
 */
export function OpenStatus({ week, hidden, className = "" }: { week: Slot[][]; hidden: boolean; className?: string }) {
  const minute = useSyncExternalStore(subscribe, getMinute, getServerMinute);
  if (hidden) return null;
  const status = minute === null ? null : openingStatus(week, parisNow(new Date(minute * 60_000)));
  return (
    <div aria-live="polite" className={`inline-flex min-h-7 items-center ${className}`}>
      {status && (
        <span className="inline-flex items-center gap-2 rounded-full border border-current/25 px-3 py-0.5 text-sm font-semibold">
          <span aria-hidden className={`size-2.5 rounded-full ${DOT[status.state]}`} />
          {status.label}
        </span>
      )}
    </div>
  );
}
