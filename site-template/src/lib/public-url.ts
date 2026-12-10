import { env } from "@/lib/env";
import type { PublicSite } from "@/lib/site";
import { canonicalUrl } from "@/lib/url-rules";

/**
 * URL publique canonique d'un site : toujours `https://<custom_domain>` quand le client en a un
 * (même si la visite arrive par la démo), sinon le domaine de la requête (clé posée par le proxy)
 * si elle est de type domaine, sinon https://<slug>.<PREVIEW_BASE_DOMAIN>.
 */
export function publicSiteUrl(site: Pick<PublicSite, "slug" | "customDomain">, siteKey?: string): string {
  return canonicalUrl(site, env().PREVIEW_BASE_DOMAIN, siteKey);
}
