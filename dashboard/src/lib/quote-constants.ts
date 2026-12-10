/** Constantes des demandes de devis, sûres côté client (aucun accès base). */

export const QUOTE_STATUSES = ["NEW", "HANDLED", "SPAM"] as const;
export type QuoteStatus = (typeof QUOTE_STATUSES)[number];
export const QUOTE_STATUS_LABELS: Record<QuoteStatus, string> = { NEW: "Nouvelle", HANDLED: "Traitée", SPAM: "Spam" };

export const QUOTE_SERVICES_MAX = 8;
export const QUOTE_SERVICE_MAX_LENGTH = 60;

