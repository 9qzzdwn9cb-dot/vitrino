import type { Metadata } from "next";

import { env } from "@/lib/env";
import { permanentRedirect } from "next/navigation";

import { parseSiteKey, wwwVariant, type SiteLookup } from "@/lib/host";
import { getPublicSite, type PublicSite } from "@/lib/site";
import { isIndexable } from "@/lib/url-rules";

export type Resolved = { kind: "root" } | { kind: "site"; site: PublicSite };

/**
 * Segment `[site]` (posé par le proxy) -> site à afficher, ou null (404).
 * Domaine inconnu mais sa variante www / sans www existe : redirection permanente vers la forme
 * enregistrée, sur le même chemin (`path`, sans paramètres de requête).
 */
export async function resolveSite(siteParam: string, path = "/"): Promise<Resolved | null> {
  const lookup = parseSiteKey(siteParam, env().PREVIEW_BASE_DOMAIN);
  if (!lookup) return null;
  if (lookup.kind === "root") return { kind: "root" };

  const site = await getPublicSite(lookup.kind === "slug" ? { slug: lookup.slug } : { domain: lookup.domain });
  if (site) return { kind: "site", site };

  if (lookup.kind === "domain") {
    const variant = wwwVariant(lookup.domain);
    if (variant && (await getPublicSite({ domain: variant }))) permanentRedirect(`https://${variant}${path}`);
  }
  return null;
}

/**
 * Indexable seulement si le site est payant (ACTIVE, PAST_DUE) ET, quand le client a un domaine,
 * que la requête arrive par ce domaine : la démo d'un client branché reste en noindex.
 */
export function siteRobots(site: PublicSite, siteKey?: string): Metadata["robots"] {
  if (site.hibernating) return { index: false, follow: false };
  return isIndexable(site, env().PREVIEW_BASE_DOMAIN, siteKey) ? { index: true, follow: true } : { index: false, follow: false };
}

/**
 * Le site visé est-il un essai en veille ? Lecture via le cache de `getPublicSite`. En cas d'erreur de lecture,
 * renvoie `onError` : false pour le comptage (échec ouvert, sans enjeu), true pour le devis (échec fermé).
 */
export async function isLookupHibernating(
  lookup: Exclude<SiteLookup, { kind: "root" }>,
  onError = false,
): Promise<boolean> {
  try {
    const site = await getPublicSite(lookup.kind === "slug" ? { slug: lookup.slug } : { domain: lookup.domain });
    return site?.hibernating === true;
  } catch {
    return onError;
  }
}
