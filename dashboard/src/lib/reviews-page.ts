import { z } from "zod";

/**
 * Page /avis : réglages saisis dans le QG (miroir de `ReviewsPage` côté backend, qui reste l'autorité).
 * Fonctions pures. RÈGLE GOOGLE : la page invite TOUS les clients de la même façon, sans tri selon la satisfaction.
 */

export const REVIEWS_TITLE_MAX = 60;
export const REVIEWS_INTRO_MAX = 300;
export const REVIEWS_URL_MAX = 2048;

const PLACE_ID_RE = /^[A-Za-z0-9_-]{1,300}$/;
const SHORT_PATH_RE = /^\/r\/[A-Za-z0-9_-]+(\/review)?\/?$/;

/** Mêmes règles que `check_google_review_url` (backend). */
export function isGoogleReviewUrl(value: string): boolean {
  if (value.length > REVIEWS_URL_MAX) return false;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f || ch === "\\") return false;
  }
  if (!value.startsWith("https://") || value.includes("#")) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash) return false;
  if (url.hostname === "search.google.com") {
    if (url.pathname !== "/local/writereview") return false;
    const params = [...url.searchParams.entries()];
    return params.length === 1 && params[0][0] === "placeid" && PLACE_ID_RE.test(params[0][1]);
  }
  if (url.hostname === "g.page") return !value.includes("?") && SHORT_PATH_RE.test(url.pathname);
  return false;
}

/** Réglages envoyés au PUT : `intro` à null = effacer ; champ absent = valeur stockée conservée. */
export const reviewsParamsSchema = z.strictObject({
  title: z.string().trim().min(1).max(REVIEWS_TITLE_MAX).optional(),
  intro: z.string().trim().min(1).max(REVIEWS_INTRO_MAX).nullable().optional(),
  googleReviewUrl: z.string().trim().refine(isGoogleReviewUrl, "Lien d'avis Google invalide.").optional(),
});

export type ReviewsParams = z.infer<typeof reviewsParamsSchema>;

/** Corps `params` depuis les champs du formulaire (champ vide : titre/lien omis, texte d'accroche effacé). */
export function buildReviewsParams(form: { title: string; intro: string; googleReviewUrl: string }): ReviewsParams {
  const title = form.title.trim();
  const url = form.googleReviewUrl.trim();
  return {
    ...(title ? { title } : {}),
    intro: form.intro.trim() === "" ? null : form.intro.trim(),
    ...(url ? { googleReviewUrl: url } : {}),
  };
}

/** URL publique de la page /avis (même règle que le backend : domaine du client, sinon démo). */
export function reviewsPublicUrl(customDomain: string | null, demoUrl: string): string {
  const domain = (customDomain ?? "").trim().toLowerCase();
  return `${domain ? `https://${domain}` : demoUrl.replace(/\/$/, "")}/avis`;
}
