import { parseSiteKey, siteKeyFromHost } from "./host.ts";

/**
 * Logique pure de POST /api/opposition (testable sans Next).
 */
export const OPT_OUT_MIN_DELAY_MS = 3_000;
export const OPT_OUT_HOST_RE = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i;
export const OPT_OUT_BOT_RE =
  /\b(?:bot|crawler|spider)\b|googlebot|bingbot|yandex|baiduspider|duckduckbot|slurp|facebookexternalhit|headlesschrome|lighthouse|pagespeed/i;

/**
 * Slug de la démo visée, déduit UNIQUEMENT du Host. Domaine personnalisé, domaine racine ou Host invalide : null
 * (l'opposition ne concerne que les démos servies sur un sous-domaine de prévisualisation).
 */
export function optOutSlug(rawHost: string | null, previewDomain: string, marketingDomain: string): string | null {
  if (!rawHost || !OPT_OUT_HOST_RE.test(rawHost)) return null;
  const key = siteKeyFromHost(rawHost, previewDomain, marketingDomain);
  const lookup = key ? parseSiteKey(key, previewDomain) : null;
  return lookup?.kind === "slug" ? lookup.slug : null;
}

/** Envoi trop rapide pour un humain (champ `t` renseigné et valide). Champ vide ou absurde : pas de contrôle. */
export function isTooFast(stamp: string, now: number): boolean {
  const t = Number(stamp);
  if (stamp === "" || !Number.isFinite(t)) return false;
  const elapsed = now - t;
  return elapsed >= -60_000 && elapsed < OPT_OUT_MIN_DELAY_MS;
}
