/**
 * Mise en veille d'un site d'essai (module PUR : testable avec `node --test`).
 * Même règle que le site public (site-template/src/lib/hibernation.ts) : essai démarré à J+0 (jour de Paris),
 * le site est en veille à partir de minuit Paris qui ouvre J+8, tant que le statut est TRIAL. Le statut en base ne change pas.
 */
import { parisDayOf } from "./radar.ts";
import { dateInWords } from "./trial-report.ts";
import { trialDay } from "./trial-sequence.ts";

export const HIBERNATION_DAY = 8;

/** Jour de Paris (YYYY-MM-DD) où la veille a commencé, ou null si le site n'est pas en veille. */
export function hibernationSince(status: string, trialStartIso: string | null, now: Date): string | null {
  if (status !== "TRIAL" || !trialStartIso || Number.isNaN(Date.parse(trialStartIso))) return null;
  if (trialDay(trialStartIso, now) < HIBERNATION_DAY) return null;
  const [y, m, d] = parisDayOf(new Date(trialStartIso)).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + HIBERNATION_DAY)).toISOString().slice(0, 10);
}

/** « Site en veille depuis le 28 novembre », ou null. */
export function hibernationLabel(status: string, trialStartIso: string | null, now: Date): string | null {
  const since = hibernationSince(status, trialStartIso, now);
  return since ? `Site en veille depuis le ${dateInWords(since)}` : null;
}
