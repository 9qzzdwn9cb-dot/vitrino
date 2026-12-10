import { validHostname } from "./host.ts";
import { normalizeRequestPath } from "./redirects.ts";

/**
 * Redirection 301 de l'adresse de démo vers le domaine du client, une fois le branchement confirmé
 * (migration 024). Module pur : testable sans Next. Tout doute = null (la démo s'affiche).
 */

/** Domaine de redirection d'une ligne `get_public_site` : seulement si `domain_redirect === true` et domaine valide. */
export function domainRedirectOf(row: unknown): string | null {
  if (typeof row !== "object" || row === null) return null;
  if (!("domain_redirect" in row) || row.domain_redirect !== true) return null;
  if (!("custom_domain" in row)) return null;
  return validHostname(row.custom_domain);
}

/**
 * URL de destination (https://<domaine><chemin>, query non reprise) ou null.
 * `requestHost` : hôte de la requête (démo). Jamais de redirection vers l'hôte demandé ; `?apercu=1` jamais redirigé.
 */
export function demoRedirectLocation(input: {
  requestHost: string | null;
  pathname: string;
  preview: boolean;
  domainRedirect: string | null;
}): string | null {
  const { requestHost, pathname, preview, domainRedirect } = input;
  if (!domainRedirect || preview) return null;
  if (requestHost === domainRedirect) return null;
  // Chemin illisible : pas de redirection. Sinon le chemin BRUT est conservé (casse et encodage intacts),
  // seul le « / » final est retiré ; un chemin qui ne commence pas par un seul « / » n'est jamais repris.
  if (pathname !== "/" && normalizeRequestPath(pathname) === null) return null;
  if (!pathname.startsWith("/") || pathname.startsWith("//") || pathname.includes("\\")) return null;
  const path = pathname === "/" ? "" : pathname.replace(/\/+$/, "");
  try {
    const url = new URL(`https://${domainRedirect}${path}`);
    return url.hostname === domainRedirect ? url.toString() : null;
  } catch {
    return null;
  }
}
