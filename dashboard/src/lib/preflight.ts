/**
 * Contrôles avant relecture d'un brouillon SMS : lecture défensive du site_config (JSON camelCase)
 * et tri de la file « À relire ». Module pur, sans dépendance à Next.
 */

const SITE_MEDIA_PATH = "/storage/v1/object/public/site-media/";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Vrai pour une URL https du bucket public Supabase `site-media`. */
export function isSiteMediaUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.pathname.startsWith(SITE_MEDIA_PATH) && url.pathname.length > SITE_MEDIA_PATH.length;
  } catch {
    return false;
  }
}

export function preflightAlerts(config: unknown): string[] {
  if (!isRecord(config) || !isRecord(config.hero) || !Array.isArray(config.servicesOrMenu)) return ["Site introuvable"];
  const alerts: string[] = [];
  if (!isSiteMediaUrl(config.hero.heroImage)) alerts.push("Héros sans vraie photo");
  const hasPrice = config.servicesOrMenu.some(
    (item) => isRecord(item) && typeof item.price === "string" && item.price.trim() !== "",
  );
  if (!hasPrice) alerts.push("Aucun tarif affiché");
  const reviews = isRecord(config.socialProof) ? config.socialProof.featuredReviews : undefined;
  if (!Array.isArray(reviews) || reviews.length === 0) alerts.push("Aucun avis cité");
  return alerts;
}

/** Non bloqués d'abord, puis score décroissant (NULL en dernier) ; ordre d'origine conservé à égalité. */
export function sortForReview<T extends { score: number | null; blocked: boolean }>(items: T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      if (a.item.blocked !== b.item.blocked) return a.item.blocked ? 1 : -1;
      const sa = a.item.score;
      const sb = b.item.score;
      if (sa !== sb) {
        if (sa === null) return 1;
        if (sb === null) return -1;
        return sb - sa;
      }
      return a.index - b.index;
    })
    .map(({ item }) => item);
}
