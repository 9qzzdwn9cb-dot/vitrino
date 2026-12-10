import { z } from "zod";

/**
 * Redirections 301 de l'ancien site (miroir de `SiteConfig.redirects` côté backend).
 * Module pur : aucune dépendance Next, utilisable depuis le proxy et testable seul.
 */

export const MAX_REDIRECTS = 200;

const SOURCE_RE = /^\/[^?#\s%]*[^/?#\s%]$/;
const TARGET_RE = /^\/(#(services|photos|infos|avis|faq|devis))?$/;

/** Chemins déjà servis par le site : une redirection ne peut pas les masquer. */
function isReservedSource(path: string): boolean {
  return (
    path === "/mentions-legales" ||
    path === "/confidentialite" ||
    path === "/ne-plus-etre-contacte" ||
    path.startsWith("/ne-plus-etre-contacte/") ||
    path === "/devis" ||
    path.startsWith("/devis/") ||
    path === "/gerer" ||
    path.startsWith("/gerer/") ||
    path === "/contact.vcf" ||
    path === "/styles" ||
    path === "/api" ||
    path.startsWith("/api/") ||
    path.startsWith("/_next/")
  );
}

export const redirectSourceSchema = z
  .string()
  .min(2)
  .max(512)
  .regex(SOURCE_RE)
  .refine((path) => path === path.toLowerCase(), "chemin en minuscules attendu")
  .refine((path) => !isReservedSource(path), "chemin réservé");

export const redirectTargetSchema = z.string().refine((value) => value === "/mentions-legales" || TARGET_RE.test(value), "destination non autorisée");

export const redirectsSchema = z
  .record(redirectSourceSchema, redirectTargetSchema)
  .refine((map) => Object.keys(map).length <= MAX_REDIRECTS, `au plus ${MAX_REDIRECTS} redirections`);

export type Redirects = Record<string, string>;

/**
 * Valide un map reçu de la base en ignorant les entrées invalides (jamais d'exception).
 * Retourne null s'il ne reste rien.
 */
export function sanitizeRedirects(raw: unknown): Redirects | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: Redirects = {};
  let count = 0;
  for (const [source, target] of Object.entries(raw)) {
    if (count >= MAX_REDIRECTS) break;
    if (redirectSourceSchema.safeParse(source).success && redirectTargetSchema.safeParse(target).success) {
      out[source] = target as string;
      count += 1;
    }
  }
  return count > 0 ? out : null;
}

/** Chemin de requête -> forme comparable : décodé, minuscules, sans `/` final. null pour l'accueil ou un chemin illisible. */
export function normalizeRequestPath(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname).normalize("NFC");
  } catch {
    return null;
  }
  const path = decoded.toLowerCase().replace(/\/+$/, "");
  return path === "" ? null : path;
}

/** Routes servies par l'application : jamais redirigées (et pas de lecture en base pour elles). */
export function isKnownRoute(path: string | null): boolean {
  if (path === null || path === "/") return true;
  return (
    path === "/mentions-legales" ||
    path === "/confidentialite" ||
    path === "/ne-plus-etre-contacte" ||
    path.startsWith("/ne-plus-etre-contacte/") ||
    path === "/devis" ||
    path.startsWith("/devis/") ||
    path === "/gerer" ||
    path.startsWith("/gerer/") ||
    path === "/contact.vcf" ||
    path === "/styles" ||
    path === "/api" ||
    path.startsWith("/api/") ||
    path === "/_next" ||
    path.startsWith("/_next/")
  );
}

export function findRedirect(map: Redirects | null | undefined, path: string): string | null {
  if (!map || !Object.hasOwn(map, path)) return null;
  return map[path] ?? null;
}
