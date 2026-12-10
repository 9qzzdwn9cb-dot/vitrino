import { z } from "zod";

import type { SitePlan, SiteStatus } from "./site-config.ts";

/**
 * Sous-pages d'un site (miroir de `SiteConfig.pages` côté backend) : pour l'instant la page `/avis`.
 * Module pur : aucune dépendance Next, utilisable depuis le proxy et testable seul.
 *
 * RÈGLE GOOGLE (non négociable) : la page invite TOUS les clients de la même façon. Ne jamais ajouter ici ni dans
 * le rendu un tri, un filtre ou une question de satisfaction préalable (« review gating », interdit par Google),
 * ni de contrepartie offerte contre un avis.
 */

export const MAX_PAGES = 5;

const text = (max: number) => z.string().trim().min(1).max(max);

const PLACE_ID_RE = /^[A-Za-z0-9_-]{1,300}$/;
const SHORT_PATH_RE = /^\/r\/[A-Za-z0-9_-]+(\/review)?\/?$/;

/** Même règles que `check_google_review_url` (backend). */
export function isGoogleReviewUrl(value: string): boolean {
  if (value.length > 2048) return false;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f || ch === "\\") return false;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  // `new URL` normalise (casse de l'hôte, port par défaut) : on exige aussi que le texte brut soit en https://.
  if (url.protocol !== "https:" || !value.startsWith("https://")) return false;
  if (url.username || url.password || url.port || url.hash || value.includes("#")) return false;
  if (url.hostname === "search.google.com") {
    if (url.pathname !== "/local/writereview") return false;
    const params = [...url.searchParams.entries()];
    return params.length === 1 && params[0][0] === "placeid" && PLACE_ID_RE.test(params[0][1]);
  }
  if (url.hostname === "g.page") {
    return url.search === "" && !value.includes("?") && SHORT_PATH_RE.test(url.pathname);
  }
  return false;
}

export const googleReviewUrlSchema = z.string().max(2048).refine(isGoogleReviewUrl, "lien d'avis Google attendu");

export const reviewsPageSchema = z.strictObject({
  kind: z.literal("reviews"),
  slug: z.literal("avis"),
  title: text(60),
  intro: text(300).nullish(),
  googleReviewUrl: googleReviewUrlSchema,
});
export type ReviewsPage = z.infer<typeof reviewsPageSchema>;

export const subPageSchema = reviewsPageSchema;
export type SubPage = z.infer<typeof subPageSchema>;

/**
 * Valide la liste brute en ignorant les pages invalides (jamais d'exception) ; un slug n'est gardé qu'une fois.
 * Retourne null s'il ne reste rien.
 */
export function sanitizePages(raw: unknown): SubPage[] | null {
  if (!Array.isArray(raw)) return null;
  const out: SubPage[] = [];
  for (const item of raw.slice(0, MAX_PAGES)) {
    const parsed = subPageSchema.safeParse(item);
    if (parsed.success && !out.some((p) => p.slug === parsed.data.slug)) out.push(parsed.data);
  }
  return out.length > 0 ? out : null;
}

/** Slugs des pages présentes dans un site_config brut (lecture tolérante, pour le proxy). */
export function pageSlugsOf(rawPages: unknown): string[] {
  return (sanitizePages(rawPages) ?? []).map((p) => p.slug);
}

/** Chemin de requête normalisé (`/avis`) -> page correspondante, ou null. */
export function findPage(pages: readonly SubPage[] | null | undefined, path: string): SubPage | null {
  if (!pages) return null;
  return pages.find((page) => `/${page.slug}` === path) ?? null;
}

/**
 * Faut-il consulter les redirections pour ce chemin ? Non si une page présente le porte : la page activée
 * gagne sur une redirection de même source (`/avis` reste une source de redirection valide quand il n'y a pas de page).
 */
export function pageOverridesRedirect(pageSlugs: readonly string[] | null | undefined, path: string): boolean {
  return !!pageSlugs?.some((slug) => `/${slug}` === path);
}

/**
 * Visibilité de la page /avis, même règle que le devis : démo ou prospect -> visible (aperçu),
 * essai actif -> visible, essai en veille -> masquée, client Premium (ACTIVE / PAST_DUE) -> visible, client Essentiel -> masquée (404).
 */
export function reviewsPageVisible(status: SiteStatus, plan: SitePlan | null, hibernating = false): boolean {
  // Essai en veille : aucun contenu ni lien Google dans le HTML (404).
  if (hibernating) return false;
  if (status === "ACTIVE" || status === "PAST_DUE") return plan === "PREMIUM";
  return true;
}
