/**
 * Certificat HTTPS du domaine d'un commerçant (Cloudflare for SaaS) : lecture de la réponse du backend et phrases du
 * QG. Module PUR (testable avec `node --test`).
 */
import { z } from "zod";

export const CERTIFICATE_STATES = ["disabled", "missing", "pending", "active", "error"] as const;
export type CertificateState = (typeof CERTIFICATE_STATES)[number];

const certificateSchema = z.object({
  domain: z.string(),
  state: z.enum(CERTIFICATE_STATES),
  hostnameStatus: z.string().nullable(),
  sslStatus: z.string().nullable(),
  errors: z.array(z.string()),
});
export type Certificate = z.infer<typeof certificateSchema>;

/** Réponse du backend validée, ou null si illisible. */
export function parseCertificate(value: unknown): Certificate | null {
  const parsed = certificateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const CERTIFICATE_LABELS: Record<CertificateState, string> = {
  disabled: "Certificat HTTPS : automatique non configuré (à créer à la main dans Cloudflare)",
  missing: "Certificat HTTPS : pas encore demandé",
  pending: "Certificat HTTPS : en attente du CNAME du commerçant (émis tout seul ensuite)",
  active: "Certificat HTTPS : actif",
  error: "Certificat HTTPS : en erreur",
};

/** Bouton proposé : créer (absent), revérifier (en attente ou en erreur), rien sinon. */
export function certificateAction(state: CertificateState): "create" | "recheck" | null {
  if (state === "missing") return "create";
  if (state === "pending" || state === "error") return "recheck";
  return null;
}

/** Suffixe du message après l'enregistrement d'un domaine. */
export function certificateNote(state: CertificateState | "unavailable"): string {
  if (state === "unavailable") return " Certificat HTTPS non demandé (Cloudflare injoignable) : utilisez « Demander le certificat ».";
  if (state === "disabled") return " Certificat HTTPS à créer à la main dans Cloudflare (automatique non configuré).";
  if (state === "active") return " Certificat HTTPS actif.";
  return " Certificat HTTPS demandé : il sera émis dès que le CNAME du commerçant sera en place.";
}
