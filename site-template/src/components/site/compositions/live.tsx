"use client";

import { useSyncExternalStore } from "react";

import type { HoursRow } from "@/lib/compositions";
import { statusParts } from "@/lib/compositions";
import { openingStatus, parisNow, type Slot } from "@/lib/opening-hours";

function subscribe(onChange: () => void) {
  const timer = setInterval(onChange, 60_000);
  return () => clearInterval(timer);
}
const getMinute = (): number | null => Math.floor(Date.now() / 60_000);
/** Rien au rendu serveur : le jour et l'heure dépendent du visiteur, jamais du cache. */
const getServerMinute = (): number | null => null;

function useParis() {
  const minute = useSyncExternalStore(subscribe, getMinute, getServerMinute);
  return minute === null ? null : parisNow(new Date(minute * 60_000));
}

/** « Ouvert maintenant jusqu'à 19 h » / « Fermé · Ouvre demain à 9 h » (heure de Paris, mis à jour chaque minute). */
export function SalonStatus({ week, variant }: { week: Slot[][]; variant: "a" | "b" | "d" | "e" }) {
  const now = useParis();
  const status = now ? openingStatus(week, now) : null;
  const parts = status ? statusParts(status) : null;
  return (
    <div aria-live="polite" className={`cmp-status cmp-status-${variant} min-h-7`}>
      {status && parts && (
        <p data-state={status.state}>
          <b>{parts.strong}</b> <span>{parts.rest}</span>
        </p>
      )}
    </div>
  );
}

/** Horaires : tableau des 7 jours (A) ou bande de 7 jours (B), jour courant (Paris) mis en avant. */
export function SalonHours({ rows, kind }: { rows: HoursRow[]; kind: "table" | "week" }) {
  const now = useParis();
  const today = now ? now.weekday : -1;
  if (kind === "table") {
    return (
      <table className="cmp-a-hours">
        <caption className="sr-only">Horaires d&apos;ouverture</caption>
        <tbody>
          {rows.map((row, index) => (
            <tr key={row.day} data-today={index === today ? "true" : undefined}>
              <th scope="row">{row.day}</th>
              <td>{row.long}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  return (
    <ul className="cmp-b-week">
      {rows.map((row, index) => (
        <li key={row.day} data-today={index === today ? "true" : undefined} data-off={row.closed ? "true" : undefined}>
          <b aria-hidden>{row.initial}</b>
          <span className="sr-only">{row.day} : {row.long}</span>
          <span aria-hidden className="cmp-b-week-hours">
            {row.closed ? "fermé" : row.short.map((slot) => <span key={slot}>{slot}</span>)}
          </span>
        </li>
      ))}
    </ul>
  );
}
