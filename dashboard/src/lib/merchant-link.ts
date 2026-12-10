/**
 * Lien de gestion du commerçant (/gerer) : module PUR (types, lecture de l'état renvoyé par le backend, libellés).
 * Le jeton n'existe que dans la réponse de création ; il n'est jamais relu ni stocké ici.
 */
import { formatParisDate } from "./paris-date.ts";

/** Statuts pour lesquels un lien peut être créé (même règle que le backend). */
export const MERCHANT_LINK_STATUSES = ["TRIAL", "ACTIVE", "PAST_DUE"] as const;

export function canHaveMerchantLink(status: string): boolean {
  return (MERCHANT_LINK_STATUSES as readonly string[]).includes(status);
}

export type MerchantLinkState =
  | { active: false }
  | { active: true; createdAt: string | null; expiresAt: string | null; lastUsedAt: string | null };

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** Réponse de `GET /businesses/{slug}/merchant-link` -> état, ou null si elle est illisible (jamais un faux « Aucun lien »). */
export function parseMerchantLinkState(raw: unknown): MerchantLinkState | null {
  if (typeof raw !== "object" || raw === null || !("active" in raw) || typeof raw.active !== "boolean") return null;
  if (!raw.active) return { active: false };
  const get = (key: string): string | null => (key in raw ? text((raw as Record<string, unknown>)[key]) : null);
  return { active: true, createdAt: get("createdAt"), expiresAt: get("expiresAt"), lastUsedAt: get("lastUsedAt") };
}

/** « Aucun lien » ou « Lien actif jusqu'au JJ/MM/AAAA · dernière utilisation JJ/MM/AAAA / jamais utilisé ». */
export function merchantLinkLabel(state: MerchantLinkState): string {
  if (!state.active) return "Aucun lien";
  const until = state.expiresAt ? formatParisDate(state.expiresAt) : null;
  const used = state.lastUsedAt ? formatParisDate(state.lastUsedAt) : null;
  return `Lien actif${until ? ` jusqu'au ${until}` : ""} · ${used ? `dernière utilisation le ${used}` : "jamais utilisé"}`;
}

/** URL de lien renvoyée à la création : https (ou http en local) seulement, jamais une autre forme. */
export function isSafeLinkUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 600) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.pathname === "/gerer" && url.searchParams.has("token");
  } catch {
    return false;
  }
}

export type CreateLinkResult =
  | { ok: true; message: string; url: string; expiresAt: string | null }
  | { ok: false; message: string };
