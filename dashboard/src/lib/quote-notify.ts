import { z } from "zod";

import type { QuoteStatus } from "./quote-constants.ts";

/** E-mail de réception des devis (migration 031) : fonctions pures, sûres côté client. */

const emailSchema = z.email().max(254);

/** Chaîne vide = effacer (`email: null`). `ok: false` si l'adresse est invalide. */
export function parseNotifyEmail(input: unknown): { ok: true; email: string | null } | { ok: false } {
  if (typeof input !== "string") return { ok: false };
  const value = input.trim().toLowerCase();
  if (value === "") return { ok: true, email: null };
  const parsed = emailSchema.safeParse(value);
  return parsed.success ? { ok: true, email: parsed.data } : { ok: false };
}

/** Miroir de backend/core/quote_mailer.py : au-delà, le serveur n'essaie plus d'envoyer. */
export const NOTIFY_MAX_ATTEMPTS = 5;
export const NOTIFY_MAX_AGE_MS = 20 * 60 * 60 * 1000;
const LIVE_STATUSES: readonly string[] = ["TRIAL", "ACTIVE", "PAST_DUE"];

export type NotifyInput = {
  /** Date d'envoi déjà formatée (heure de Paris), null si pas envoyée. */
  sentDate: string | null;
  hasAddress: boolean;
  /** Statut du commerce (`businesses.status`). */
  businessStatus: string;
  status: QuoteStatus;
  attempts: number;
  createdAt: string;
  /** Instant de référence (ms) ; par défaut maintenant. */
  now?: number;
};

/** Phrase d'état d'envoi sous une demande : n'annonce « en attente » que si le serveur va encore essayer. */
export function notifyStatusText(i: NotifyInput): string {
  if (i.sentDate) return `Envoyée au commerçant le ${i.sentDate}`;
  if (!i.hasAddress) return "Non envoyée : aucune adresse de réception";
  if (i.status !== "NEW") return "Non envoyée (demande traitée ou indésirable avant l'envoi)";
  if (!LIVE_STATUSES.includes(i.businessStatus)) return "Non envoyée : le site n'est ni en essai ni client";
  const age = (i.now ?? Date.now()) - Date.parse(i.createdAt);
  if (i.attempts >= NOTIFY_MAX_ATTEMPTS || !(age < NOTIFY_MAX_AGE_MS)) return "Non envoyée (échec ou trop ancienne)";
  return i.attempts > 0 ? "Envoi en échec, nouvel essai en cours" : "Envoi en attente";
}
