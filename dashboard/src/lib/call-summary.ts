/**
 * Résumé IA d'un appel (étape 74) : fonctions PURES (testables avec node --test), utilisables côté client ET serveur.
 * Le backend propose (journal, faits, relance) ; rien n'est écrit sans validation du fondateur.
 */

import { z } from "zod";

import { parisLocalToIso } from "../components/crm/paris-time.ts";
import { OPT_OUT_RE } from "./opt-out.ts";
import { addDays, isValidDate, parisToday } from "./site-extras.ts";

export const NOTES_MIN = 20;
export const NOTES_MAX = 4000;
/** Même liste que FACT_CATEGORIES de lib/crm.ts (server-only, donc dupliquée ici). */
export const SUMMARY_CATEGORIES = ["HORAIRES", "PREFERENCE", "INTERDIT", "INFO"] as const;
export type SummaryCategory = (typeof SUMMARY_CATEGORIES)[number];
/** Plafonds du bloc « Enregistrer » (en plus des LIMITS de lib/crm.ts appliqués par l'action). */
export const MAX_FACTS_PER_SAVE = 10;
/** La relance se programme de demain à J+90. */
export const FOLLOW_UP_MAX_DAYS = 90;
/** Heure d'échéance d'une relance créée depuis une date seule : 9 h, heure de Paris (début de la fenêtre d'envoi). */
export const FOLLOW_UP_HOUR = "09:00";

const dateField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const callSummaryResponseSchema = z.object({
  summary: z.string().nullable(),
  facts: z.array(z.object({ category: z.enum(SUMMARY_CATEGORIES), fact: z.string(), quote: z.string() })),
  follow_up: z.object({ due_date: dateField, note: z.string(), quote: z.string() }).nullable(),
  dropped: z.object({ facts: z.number().int().min(0), follow_up: z.boolean(), summary: z.boolean() }),
  cost_usd: z.number().min(0),
});
export type CallSummaryResponse = z.infer<typeof callSummaryResponseSchema>;

export function parseCallSummary(raw: unknown): CallSummaryResponse | null {
  const parsed = callSummaryResponseSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Les notes évoquent une opposition (même détection large que la prospection). Rien d'automatique. */
export function mentionsOptOut(notes: string): boolean {
  return OPT_OUT_RE.test(notes);
}

export const OPT_OUT_WARNING = "Les notes évoquent une opposition. Si c'est le cas, inscrivez-la avec le bouton d'opposition de la fiche.";

/** Notes utilisables : 20 à 4000 caractères après trim. */
export function notesLength(notes: string): number {
  return notes.trim().length;
}
export const notesValid = (notes: string): boolean => notesLength(notes) >= NOTES_MIN && notesLength(notes) <= NOTES_MAX;

/**
 * Erreur de date de relance (null = valide) : jour ouvré (lun-ven), de demain à J+90, jours de Paris.
 * `now` est un instant ; le jour de Paris en est déduit.
 */
export function followUpDateError(date: string, now: Date): string | null {
  if (!isValidDate(date)) return "Date de relance invalide.";
  const today = parisToday(now);
  if (date <= today) return "La relance doit être à partir de demain.";
  if (date > addDays(today, FOLLOW_UP_MAX_DAYS)) return `La relance ne peut pas dépasser ${FOLLOW_UP_MAX_DAYS} jours.`;
  const [y, m, d] = date.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (weekday === 0 || weekday === 6) return "La relance doit tomber un jour ouvré (du lundi au vendredi).";
  return null;
}

/** Échéance ISO (UTC) d'une relance : 9 h de Paris le jour choisi ; null si la date est illisible. */
export function followUpDueAt(date: string): string | null {
  return isValidDate(date) ? parisLocalToIso(`${date}T${FOLLOW_UP_HOUR}`) : null;
}

export type FormFact = { id: string; checked: boolean; category: SummaryCategory; text: string; quote: string };
export type SummaryForm = {
  journal: { checked: boolean; text: string };
  /** Mention affichée sous le journal (résumé écarté par le backend). */
  journalNote: string | null;
  facts: FormFact[];
  followUp: { checked: boolean; date: string; note: string; quote: string } | null;
  followUpNote: string | null;
  droppedFactsNote: string | null;
};

export function droppedFactsLabel(n: number): string | null {
  if (n <= 0) return null;
  return `${n} fait${n > 1 ? "s" : ""} écarté${n > 1 ? "s" : ""} : absent${n > 1 ? "s" : ""} des notes ou déjà en mémoire`;
}

/** Valeurs initiales du formulaire à partir de la réponse du backend (tout coché sauf un résumé vide). */
export function buildInitialForm(res: CallSummaryResponse): SummaryForm {
  const summary = res.summary?.trim() ?? "";
  return {
    journal: { checked: summary !== "", text: summary },
    journalNote: summary === "" && res.dropped.summary ? "Résumé écarté : chiffres absents des notes" : null,
    facts: res.facts.map((f, i) => ({ id: `fact-${i}`, checked: f.category !== "INTERDIT", category: f.category, text: f.fact, quote: f.quote })),
    followUp: res.follow_up ? { checked: true, date: res.follow_up.due_date, note: res.follow_up.note, quote: res.follow_up.quote } : null,
    followUpNote: !res.follow_up && res.dropped.follow_up ? "Relance écartée : date ou citation invalide" : null,
    droppedFactsNote: droppedFactsLabel(res.dropped.facts),
  };
}

export const factsLabel = (n: number): string => `${n} fait${n > 1 ? "s" : ""}`;

/** « Enregistré : journal, 2 faits, relance » (seulement ce qui a été écrit). */
export function savedMessage(done: { journal: boolean; facts: number; followUp: boolean }): string {
  const parts: string[] = [];
  if (done.journal) parts.push("journal");
  if (done.facts > 0) parts.push(factsLabel(done.facts));
  if (done.followUp) parts.push("relance");
  return parts.length ? `Enregistré : ${parts.join(", ")}` : "Rien n'a été enregistré";
}

/** Coût d'une proposition, en petit : « ≈ 0,1 ct » (jamais 0 : l'appel a un coût réel). */
export function costLabel(usd: number): string {
  const cents = usd * 100;
  if (!(cents > 0)) return "≈ 0 ct";
  if (cents < 0.05) return "< 0,1 ct";
  if (cents < 100) return `≈ ${(cents < 10 ? Math.round(cents * 10) / 10 : Math.round(cents)).toString().replace(".", ",")} ct`;
  return `≈ ${usd.toFixed(2).replace(".", ",")} $`;
}

/** Résultat d'écriture par élément : `ok` écrit, `failed` en erreur, `skipped` non demandé. */
export type PartStatus = "ok" | "failed" | "skipped";
export type SaveParts = { journal: PartStatus; facts: PartStatus[]; followUp: PartStatus };

/** Message d'un enregistrement partiel : ce qui est écrit, ce qui a échoué. */
export function saveReport(parts: SaveParts): { ok: boolean; message: string } {
  const done = { journal: parts.journal === "ok", facts: parts.facts.filter((s) => s === "ok").length, followUp: parts.followUp === "ok" };
  const failed: string[] = [];
  if (parts.journal === "failed") failed.push("journal");
  const failedFacts = parts.facts.filter((s) => s === "failed").length;
  if (failedFacts > 0) failed.push(factsLabel(failedFacts));
  if (parts.followUp === "failed") failed.push("relance");
  if (failed.length === 0) return { ok: true, message: savedMessage(done) };
  const written = done.journal || done.facts > 0 || done.followUp;
  return { ok: false, message: `${written ? `${savedMessage(done)}. ` : ""}Échec : ${failed.join(", ")} (réessayez : ce qui est déjà écrit ne sera pas dupliqué).` };
}
