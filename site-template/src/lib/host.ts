/**
 * Résolution multi-tenant : Host HTTP -> clé de site -> recherche Supabase.
 *
 * Le proxy réécrit chaque requête `https://<host>/<chemin>` vers
 * `/<clé>/<chemin>`. La clé est le hostname normalisé (ou ROOT_KEY pour le
 * domaine de la marque), puis la page la traduit en recherche par slug
 * (`<slug>.<domaine>`, `<slug>.localhost`) ou par domaine personnalisé.
 */

/** Clé réservée au domaine racine (domaine de la marque). Sans point : jamais un hostname client. */
export const ROOT_KEY = "root";

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const HOSTNAME_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export type SiteLookup =
  | { kind: "root" }
  | { kind: "slug"; slug: string }
  | { kind: "domain"; domain: string };

/** `Boulangerie-Martin.<domaine>:443.` -> `boulangerie-martin.<domaine>` */
export function normalizeHost(raw: string | null): string | null {
  if (!raw) return null;
  const host = raw.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  return host.length > 0 ? host : null;
}

function isRootHost(host: string, rootDomain: string, marketingDomain?: string): boolean {
  return (
    host === rootDomain ||
    host === `www.${rootDomain}` ||
    (!!marketingDomain && (host === marketingDomain || host === `www.${marketingDomain}`)) ||
    host === "localhost" ||
    host === "127.0.0.1"
  );
}

/** Clé de réécriture pour un Host entrant, ou null si le Host est invalide. */
export function siteKeyFromHost(
  rawHost: string | null,
  rootDomain: string,
  marketingDomain?: string,
): string | null {
  const host = normalizeHost(rawHost);
  if (!host) return null;
  if (isRootHost(host, rootDomain, marketingDomain)) return ROOT_KEY;
  return parseSiteKey(host, rootDomain) ? host : null;
}

/**
 * Variante www d'un domaine client : ajoute `www.` s'il est absent, le retire sinon. Sert à rediriger
 * `martin.fr` vers `www.martin.fr` (forme enregistrée) quand seule l'autre forme existe en base.
 * null pour un sous-domaine ordinaire (`blog.martin.fr` : pas de variante) ou une valeur invalide.
 */
export function wwwVariant(domain: string): string | null {
  if (domain.startsWith("www.")) {
    const apex = domain.slice(4);
    return HOSTNAME_RE.test(apex) ? apex : null;
  }
  // Domaine nu seulement (2 labels ; .co.uk et assimilés non gérés : pas de variante, donc 404).
  return domain.split(".").length === 2 && HOSTNAME_RE.test(domain) ? `www.${domain}` : null;
}

/** Nom d'hôte valide (minuscules, au moins un point, TLD alphabétique) : forme normalisée ou null. */
export function validHostname(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const host = normalizeHost(raw);
  return host && HOSTNAME_RE.test(host) ? host : null;
}

/** Traduit une clé (segment d'URL) en recherche. null = clé invalide -> 404. */
export function parseSiteKey(rawKey: string, rootDomain: string): SiteLookup | null {
  let key: string;
  try {
    key = decodeURIComponent(rawKey).toLowerCase();
  } catch {
    return null;
  }
  if (key === ROOT_KEY) return { kind: "root" };

  for (const suffix of [`.${rootDomain}`, ".localhost"]) {
    if (key.endsWith(suffix)) {
      const slug = key.slice(0, -suffix.length);
      return SLUG_RE.test(slug) && slug.length <= 63 ? { kind: "slug", slug } : null;
    }
  }
  return HOSTNAME_RE.test(key) ? { kind: "domain", domain: key } : null;
}
