/**
 * Choix des avis affichés sur le site (module PUR : testable avec `node --test`).
 * Miroir de backend/core/reviews.py : même règle d'affichage, même maximum. Le backend revérifie tout et recopie les
 * textes mot pour mot ; le QG n'envoie que des numéros d'avis.
 */

export const REVIEWS_MAX_CHOSEN = 6;
const MIN_RATING = 4;
const MIN_TEXT = 20;
const MAX_TEXT = 600;
const MAX_AUTHOR = 80;

export type GoogleReview = {
  /** Position dans raw_data.reviews : c'est ce numéro qui est envoyé au backend. */
  id: number;
  author: string;
  text: string;
  rating: number | null;
  /** null = affichable, sinon la raison. */
  blocked: string | null;
};

export type FeaturedReview = { author: string; text: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Raison pour laquelle un avis ne peut pas être affiché, ou null. Le backend compare les textes tels quels. */
export function blockedReason(author: string, text: string, rating: number | null): string | null {
  const textLength = [...text].length; // points de code, comme len() en Python (un emoji = 1)
  if (rating !== null && rating < MIN_RATING) return `${rating} étoile${rating > 1 ? "s" : ""} : moins de ${MIN_RATING}`;
  if (textLength < MIN_TEXT) return "texte trop court";
  if (textLength > MAX_TEXT) return `texte trop long (plus de ${MAX_TEXT} caractères)`;
  if ([...author].length > MAX_AUTHOR) return "nom d'auteur trop long";
  return null;
}

/** Avis Google de raw_data (tolérant : une entrée illisible est sautée, mais garde sa place dans la numérotation). */
export function parseGoogleReviews(rawData: unknown): GoogleReview[] {
  const list = isRecord(rawData) && Array.isArray(rawData.reviews) ? rawData.reviews : [];
  return list.flatMap((r, id) => {
    if (!isRecord(r) || typeof r.author !== "string" || typeof r.text !== "string") return [];
    const author = r.author.trim();
    const text = r.text.trim();
    const rating = typeof r.rating === "number" ? r.rating : null;
    return [{ id, author, text, rating, blocked: blockedReason(author, text, rating) }];
  });
}

/** Avis actuellement affichés (site_config.socialProof.featuredReviews), entrées illisibles ignorées. */
export function parseFeatured(siteConfig: unknown): FeaturedReview[] {
  const proof = isRecord(siteConfig) && isRecord(siteConfig.socialProof) ? siteConfig.socialProof : {};
  const list = Array.isArray(proof.featuredReviews) ? proof.featuredReviews : [];
  return list.flatMap((r) => (isRecord(r) && typeof r.author === "string" && typeof r.text === "string" ? [{ author: r.author, text: r.text }] : []));
}

/** Numéros des avis Google correspondant aux avis affichés, dans l'ordre d'affichage. Un avis affiché qu'on ne
 * retrouve pas (texte modifié depuis) n'est pas coché : `missing` le compte, pour prévenir avant d'enregistrer. */
export function initialChoice(google: GoogleReview[], featured: FeaturedReview[]): { ids: number[]; missing: number } {
  const ids: number[] = [];
  let missing = 0;
  for (const f of featured) {
    const hit = google.find((g) => g.author === f.author.trim() && g.text === f.text.trim() && !ids.includes(g.id));
    if (hit) ids.push(hit.id);
    else missing += 1;
  }
  return { ids, missing };
}

/** Coche ou décoche (ajout en fin de liste, au plus REVIEWS_MAX_CHOSEN). */
export function toggleChoice(ids: number[], id: number): number[] {
  if (ids.includes(id)) return ids.filter((x) => x !== id);
  return ids.length >= REVIEWS_MAX_CHOSEN ? ids : [...ids, id];
}

/** Déplace l'avis à la position `index` de `delta` (‑1 = monter). */
export function moveChoice(ids: number[], index: number, delta: -1 | 1): number[] {
  const to = index + delta;
  if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}
