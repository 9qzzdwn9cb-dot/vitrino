import { parseSiteKey } from "./host.ts";

/** Règles pures (sans env ni alias) : testables directement. */

/**
 * URL publique canonique : `https://<customDomain>` si le client a un domaine (quelle que soit
 * l'adresse de visite) ; sinon le domaine de la requête si la clé est de type domaine, sinon
 * `https://<slug>.<previewBase>`.
 */
export function canonicalUrl(
  site: { slug: string; customDomain: string | null },
  previewBase: string,
  siteKey?: string,
): string {
  if (site.customDomain) return `https://${site.customDomain}`;
  const lookup = siteKey ? parseSiteKey(siteKey, previewBase) : null;
  if (lookup?.kind === "domain") return `https://${lookup.domain}`;
  return `https://${site.slug}.${previewBase}`;
}

/**
 * Indexable : statut ACTIVE/PAST_DUE ET (pas de domaine client OU requête arrivée par ce domaine).
 * La démo `<slug>.<domaine>` d'un client branché reste donc en noindex (pas de doublon).
 */
export function isIndexable(
  site: { status: string; customDomain: string | null },
  previewBase: string,
  siteKey?: string,
): boolean {
  if (site.status !== "ACTIVE" && site.status !== "PAST_DUE") return false;
  if (!site.customDomain) return true;
  const lookup = siteKey ? parseSiteKey(siteKey, previewBase) : null;
  return lookup?.kind === "domain" && lookup.domain === site.customDomain.toLowerCase();
}
