/** Export JSON des données d'un site (module PUR : testable avec `node --test`). */

export type ExportQuote = {
  id: string;
  created_at: string;
  name: string;
  phone: string | null;
  email: string | null;
  service: string | null;
  message: string;
  status: string;
  handled_at: string | null;
};

export const QUOTE_EXPORT_COLUMNS = "id, created_at, name, phone, email, service, message, status, handled_at";

/**
 * Photos du commerçant : URL http(s) uniques du stockage Supabase (bucket public `site-media`, chemin
 * `/storage/v1/object/public/`) trouvées par parcours récursif, dans l'ordre de rencontre. Les liens de
 * réservation, réseaux sociaux et images de secours (Unsplash) ne sont pas ses photos : ignorés.
 */
export function collectPhotoUrls(value: unknown): string[] {
  const seen = new Set<string>();
  const walk = (v: unknown, depth: number): void => {
    if (depth > 50) return;
    if (typeof v === "string") {
      if (/^https?:\/\/\S+$/i.test(v) && v.includes("/storage/v1/object/public/")) seen.add(v);
    } else if (Array.isArray(v)) {
      for (const item of v) walk(item, depth + 1);
    } else if (v && typeof v === "object") {
      for (const item of Object.values(v)) walk(item, depth + 1);
    }
  };
  walk(value, 0);
  return [...seen];
}

/** Nom de fichier sûr : [a-z0-9-] uniquement. */
export function exportFilename(slug: string): string {
  const clean = slug.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return `${clean || "site"}-donnees-site.json`;
}

export type SiteExport = {
  exportedAt: string;
  business: { name: string; slug: string; customDomain: string | null };
  siteConfig: unknown;
  photos: string[];
  quoteRequests: ExportQuote[] | null;
  quoteRequestsError?: true;
};

export function buildSiteExport(input: {
  now: Date;
  business: { name: string; slug: string; customDomain: string | null };
  siteConfig: unknown;
  /** null = lecture impossible : le champ est omis de l'export (quoteRequests: null + quoteRequestsError). */
  quoteRequests: ExportQuote[] | null;
}): SiteExport {
  return {
    exportedAt: input.now.toISOString(),
    business: { name: input.business.name, slug: input.business.slug, customDomain: input.business.customDomain },
    siteConfig: input.siteConfig,
    photos: collectPhotoUrls(input.siteConfig),
    quoteRequests: input.quoteRequests,
    ...(input.quoteRequests === null ? { quoteRequestsError: true as const } : {}),
  };
}

const ZIP_FILENAME_RE = /^[a-z0-9-]+-site-\d{4}-\d{2}-\d{2}\.zip$/;

/** Nom de l'archive d'après Content-Disposition du backend ; absent ou inattendu : `site.zip`. */
export function zipFilenameFrom(header: string | null | undefined): string {
  const match = /filename="([^"]{1,120})"/.exec(header ?? "");
  return match && ZIP_FILENAME_RE.test(match[1]) ? match[1] : "site.zip";
}
