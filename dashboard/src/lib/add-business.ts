import { z } from "zod";

import { placeLabel } from "./validation.ts";

/** Ajout manuel d'un commerce (contrat backend : POST /places/search et POST /businesses/manual). Fonctions pures. */

export type LeadSource = "HUNTER" | "MANUAL" | "INBOUND";

export const LEAD_SOURCES: readonly LeadSource[] = ["HUNTER", "MANUAL", "INBOUND"];

export const isLeadSource = (value: unknown): value is LeadSource => typeof value === "string" && (LEAD_SOURCES as readonly string[]).includes(value);

/** Mention de provenance ; null pour le Hunter (rien à afficher). */
export function leadSourceLabel(source: LeadSource | null | undefined): string | null {
  if (source === "MANUAL") return "Ajouté par vous";
  if (source === "INBOUND") return "Vous a contacté";
  return null;
}

export const searchSchema = z.object({
  name: z.string().trim().min(2).max(80).regex(/^[\p{L}\p{N}]([\p{L}\p{N}]|['’ &.,+/()-])*$/u, "Nom : lettres, chiffres et ponctuation courante."),
  city: placeLabel(60),
});

/** Miroir de PLACE_ID_PATTERN (backend/agents/hunter.py) : identifiant de fiche Google, jamais un lien. */
export const PLACE_ID_PATTERN = /^ChIJ[A-Za-z0-9_-]{10,}$/;

export const addSchema = z
  .object({
    placeId: z.string().trim().max(300).regex(PLACE_ID_PATTERN, "Identifiant de fiche Google invalide."),
    niche: placeLabel(40),
    source: z.enum(["MANUAL", "INBOUND"]),
    contactRequestId: z.uuid().nullable(),
  })
  // « Il nous a contactés » n'existe qu'avec un vrai message reçu : sinon le SMS citerait une fausse source du numéro.
  .refine((v) => (v.source === "INBOUND") === (v.contactRequestId !== null), {
    message: "La provenance « Il nous a contactés » exige un message reçu sur le site.",
    path: ["source"],
  });

export type PlaceCandidate = {
  placeId: string;
  title: string;
  address: string | null;
  category: string | null;
  website: string | null;
};

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v : null);

/** Réponse du backend lue de façon défensive (≤ 5 fiches). */
export function parseCandidates(raw: unknown): PlaceCandidate[] {
  const list = (raw as { candidates?: unknown } | null)?.candidates;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 5).flatMap((c: unknown) => {
    const o = (c ?? {}) as Record<string, unknown>;
    const placeId = str(o.placeId);
    const title = str(o.title);
    return placeId && title ? [{ placeId, title, address: str(o.address), category: str(o.category), website: str(o.website) }] : [];
  });
}

export type AddOutcome = { kind: "created"; slug: string; warnings: string[] } | { kind: "refused"; reason: string } | { kind: "unknown" };

/** Résultat d'un job ADD_BUSINESS réussi : `slug` (et avertissements) si la fiche est créée, sinon `reason`. */
export function parseAddResult(result: Record<string, unknown> | null): AddOutcome {
  const slug = str(result?.slug);
  if (slug) {
    const warnings: string[] = [];
    if (result?.opposition_list === true) warnings.push("Ce commerce figure sur la liste d'opposition (STOP ou déjà contacté) : aucun SMS de prospection.");
    if (result?.registry_blocked === true)
      warnings.push("Opposition à la prospection au registre des entreprises : inscrite sur la liste d’opposition, aucun SMS de prospection. Vous pouvez lui répondre vous-même.");
    return { kind: "created", slug, warnings };
  }
  const reason = str(result?.reason);
  return reason ? { kind: "refused", reason } : { kind: "unknown" };
}

/** Seuls les liens http(s) sont rendus cliquables. */
export function safeHttpUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}
