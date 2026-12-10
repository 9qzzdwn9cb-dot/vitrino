/**
 * Bandeau d'annonce et FAQ d'un site : types et règles, miroir du contrat backend / site-template
 * (`flashBanner`, `faq` de site_config). Fonctions pures, utilisables côté client ET serveur.
 * Toutes les dates sont des jours calendaires `YYYY-MM-DD` en heure de Paris.
 */

export const BANNER_KINDS = ["info", "urgent", "closure"] as const;
export type BannerKind = (typeof BANNER_KINDS)[number];

export const BANNER_KIND_LABELS: Record<BannerKind, string> = {
  info: "Info",
  urgent: "Urgent",
  closure: "Congés / fermeture",
};

export const BANNER_TEXT_MAX = 140;
export const BANNER_MAX_DAYS = 60;
export const FAQ_QUESTION_MAX = 140;
export const FAQ_ANSWER_MAX = 500;
export const FAQ_MAX_ITEMS = 8;
export const FAQ_MIN_DISPLAYED = 3;

export type Banner = { text: string; kind: BannerKind; startsOn: string | null; endsOn: string };
export type FaqItem = { question: string; answer: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Date calendaire valide (31 février refusé). */
export function isValidDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** Jour de Paris à cet instant. */
export function parisToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Jours entre deux dates valides (b - a). */
export function daysBetween(a: string, b: string): number {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86_400_000);
}

/** `2026-11-24` -> `24/11/2026`. */
export function formatDate(date: string): string {
  const [y, m, d] = date.split("-");
  return `${d}/${m}/${y}`;
}

/** Messages d'erreur du bandeau (vide = valide). `today` = jour de Paris. */
export function validateBanner(banner: Banner, today: string): string[] {
  const errors: string[] = [];
  const text = banner.text.trim();
  if (text.length === 0) errors.push("Le texte du bandeau est obligatoire.");
  if (text.length > BANNER_TEXT_MAX) errors.push(`Le texte dépasse ${BANNER_TEXT_MAX} caractères.`);
  if (!BANNER_KINDS.includes(banner.kind)) errors.push("Type de bandeau inconnu.");

  if (!isValidDate(banner.endsOn)) {
    errors.push("La date de fin est obligatoire et doit être une date valide.");
    return errors;
  }
  if (banner.startsOn !== null && !isValidDate(banner.startsOn)) {
    errors.push("La date de début n'est pas une date valide.");
    return errors;
  }
  if (banner.startsOn !== null) {
    const span = daysBetween(banner.startsOn, banner.endsOn);
    if (span < 0) errors.push("La date de fin doit être postérieure ou égale à la date de début.");
    else if (span > BANNER_MAX_DAYS) errors.push(`Le bandeau dure au plus ${BANNER_MAX_DAYS} jours (du début à la fin).`);
  }
  if (banner.endsOn < today) errors.push("La date de fin est déjà passée (heure de Paris).");
  else if (daysBetween(today, banner.endsOn) > BANNER_MAX_DAYS) {
    errors.push(`La date de fin doit être dans les ${BANNER_MAX_DAYS} jours à venir (au plus le ${formatDate(addDays(today, BANNER_MAX_DAYS))}).`);
  }
  return errors;
}

/** Messages d'erreur de la FAQ (vide = valide). */
export function validateFaq(items: FaqItem[]): string[] {
  const errors: string[] = [];
  if (items.length > FAQ_MAX_ITEMS) errors.push(`Au plus ${FAQ_MAX_ITEMS} questions.`);
  items.forEach((item, index) => {
    const n = index + 1;
    const q = item.question.trim();
    const a = item.answer.trim();
    if (!q) errors.push(`Question ${n} : la question est vide.`);
    else if (q.length > FAQ_QUESTION_MAX) errors.push(`Question ${n} : plus de ${FAQ_QUESTION_MAX} caractères.`);
    if (!a) errors.push(`Question ${n} : la réponse est vide.`);
    else if (a.length > FAQ_ANSWER_MAX) errors.push(`Question ${n} : réponse de plus de ${FAQ_ANSWER_MAX} caractères.`);
  });
  return errors;
}
