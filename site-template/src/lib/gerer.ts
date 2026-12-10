import { addDays, parisToday } from "./flash-banner.ts";

/**
 * Espace de gestion du commerçant (/gerer) : fonctions pures (jeton, cookie, codes d'erreur, dates de Paris).
 * Aucune dépendance Next : testable seule. Le jeton ne doit JAMAIS apparaître dans un log, une URL de page ou un message.
 */

export const GERER_COOKIE = "gerer";
export const GERER_PATH = "/gerer";
export const COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const MAX_BANNER_FORM_BYTES = 4 * 1024;
export const BANNER_MIN = 3;
export const BANNER_MAX = 140;
export const BANNER_MAX_DAYS = 60;
/** Formats acceptés par le backend ; sans HEIC, Safari iPhone convertit la photo en JPEG à l'envoi. */
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const TOKEN_RE = /^[A-Za-z0-9_-]{32,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Jeton au bon format, sinon null (aucune requête n'est alors faite). */
export function parseToken(value: unknown): string | null {
  return typeof value === "string" && TOKEN_RE.test(value) ? value : null;
}

/** Hôte local de développement : seul cas où le cookie n'est pas `Secure`. */
export function isLocalHost(host: string | null | undefined): boolean {
  const name = (host ?? "").trim().toLowerCase().replace(/:\d+$/, "");
  return name === "localhost" || name === "127.0.0.1" || name.endsWith(".localhost");
}

export type CookieOptions = {
  name: string;
  value: string;
  httpOnly: true;
  secure: boolean;
  sameSite: "lax";
  path: string;
  maxAge: number;
};

export function sessionCookie(token: string, host: string | null | undefined): CookieOptions {
  return {
    name: GERER_COOKIE,
    value: token,
    httpOnly: true,
    secure: !isLocalHost(host),
    sameSite: "lax",
    path: GERER_PATH,
    maxAge: COOKIE_MAX_AGE_SECONDS,
  };
}

/** Même cookie, vidé et expiré (mêmes attributs : sinon le navigateur ne le remplace pas). */
export function clearedCookie(host: string | null | undefined): CookieOptions {
  return { ...sessionCookie("", host), maxAge: 0 };
}

// --- Codes d'erreur (jamais le texte saisi dans l'URL) --------------------------------------------------------

export const ERROR_MESSAGES = {
  lien: "Ce lien n'est plus valable. Demandez un nouveau lien à {BRAND}.",
  origine: "Envoi refusé : rechargez la page puis réessayez.",
  texte: `Le texte du bandeau doit faire entre ${BANNER_MIN} et ${BANNER_MAX} caractères.`,
  date: `Choisissez une date de fin entre aujourd'hui et dans ${BANNER_MAX_DAYS} jours.`,
  invalide: "Le bandeau n'a pas été accepté : vérifiez le texte (sans lien internet) et la date.",
  "aucun-bandeau": "Aucun bandeau de fermeture à retirer.",
  "bandeau-indisponible": "Le bandeau n'est pas encore disponible sur votre site. Prévenez {BRAND} par message.",
  patientez: "Patientez quelques secondes avant de réessayer.",
  "limite-photos": "Limite de 10 photos par jour atteinte. Réessayez demain.",
  "bibliotheque-pleine": "Votre bibliothèque de photos est pleine. Prévenez {BRAND} pour en libérer.",
  "photo-absente": "Choisissez une photo à envoyer.",
  "photo-format": "Format non accepté : envoyez une photo JPEG, PNG ou WebP.",
  "photo-taille": "Cette photo est trop lourde (8 Mo au maximum).",
  "photo-refusee": "Cette photo n'a pas pu être utilisée (image floue, unie ou illisible). Essayez une autre photo.",
  "export-patientez": "Patientez une minute avant un nouvel export.",
  "rien-a-exporter": "Rien à exporter pour le moment.",
  "export-volumineux": "Votre site est trop volumineux pour un export automatique : demandez-le à {BRAND}.",
  indisponible: "Cet envoi est indisponible pour le moment. Réessayez plus tard.",
  erreur: "Une erreur est survenue. Réessayez dans un instant.",
} as const;

export type ErrorCode = keyof typeof ERROR_MESSAGES;

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && Object.hasOwn(ERROR_MESSAGES, value);
}

/** Message d'un code d'erreur (valeur d'URL inconnue : null). `{BRAND}` est remplacé par le nom de marque. */
export function errorMessage(code: unknown, brand: string): string | null {
  return isErrorCode(code) ? ERROR_MESSAGES[code].replace("{BRAND}", brand) : null;
}

export const OK_MESSAGES = {
  bandeau: "Bandeau publié. Il s'affiche maintenant sur votre site.",
  retrait: "Bandeau retiré.",
  photo: "Photo envoyée, merci. {BRAND} l'ajoutera à votre site.",
} as const;

export type OkCode = keyof typeof OK_MESSAGES;

export function okMessage(code: unknown, brand: string): string | null {
  return typeof code === "string" && Object.hasOwn(OK_MESSAGES, code) ? OK_MESSAGES[code as OkCode].replace("{BRAND}", brand) : null;
}

export type Action = "bandeau" | "retrait" | "photo" | "export";

/** Code d'erreur d'une réponse du backend (statut HTTP + message du backend, lu seulement pour distinguer les 429). */
export function codeForStatus(status: number, action: Action, detail = ""): ErrorCode {
  if (status === 401) return "lien";
  if (action === "export") {
    if (status === 429) return "export-patientez";
    if (status === 409) return "rien-a-exporter";
    if ((status === 413 || status === 422) && /volumineux/i.test(detail)) return "export-volumineux";
    return status === 503 ? "indisponible" : "erreur";
  }
  if (status === 429) return /photo/i.test(detail) ? "limite-photos" : "patientez";
  if (status === 409) {
    if (action === "photo") return "bibliotheque-pleine";
    return /indisponible/i.test(detail) ? "bandeau-indisponible" : action === "retrait" ? "aucun-bandeau" : "erreur";
  }
  if (status === 413) return "photo-taille";
  if (status === 422) {
    if (action !== "photo") return "invalide";
    return /pas pu être traitée/i.test(detail) ? "photo-refusee" : "photo-format";
  }
  if (status === 503) return "indisponible";
  return "erreur";
}

// --- Bandeau : bornes de date (Paris) -------------------------------------------------------------------------

export function dateBounds(now: Date): { min: string; max: string } {
  const min = parisToday(now);
  return { min, max: addDays(min, BANNER_MAX_DAYS) };
}

export function isValidBannerDate(value: string, now: Date): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const real = new Date(Date.UTC(y, m - 1, d));
  if (real.getUTCFullYear() !== y || real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) return false;
  const { min, max } = dateBounds(now);
  return value >= min && value <= max;
}

/** Texte du bandeau : espaces superposés réduits, bornes 3 à 140. Le backend revalide (liens, caractères). */
export function cleanBannerText(value: string): string | null {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length >= BANNER_MIN && text.length <= BANNER_MAX ? text : null;
}

/** `2026-12-24` -> `24/12/2026` (valeur invalide : chaîne vide). */
export function formatFrDate(iso: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}

/** Date d'un instant ISO (expiration du lien) -> jour de Paris `JJ/MM/AAAA`. */
export function formatParisDate(iso: string | null | undefined): string {
  const time = Date.parse(iso ?? "");
  return Number.isNaN(time) ? "" : formatFrDate(parisToday(new Date(time)));
}

export function isAllowedPhotoType(value: string): boolean {
  return (PHOTO_TYPES as readonly string[]).includes(value.toLowerCase());
}

// --- Export « Télécharger mon site » ---------------------------------------------------------------------------

export const MAX_EXPORT_BYTES = 60 * 1024 * 1024;
const EXPORT_FILENAME_RE = /^[a-z0-9-]+-site-\d{4}-\d{2}-\d{2}\.zip$/;

/** Nom de fichier de l'archive d'après l'en-tête Content-Disposition ; valeur absente ou inattendue : `site.zip`. */
export function exportFilenameFrom(header: string | null | undefined): string {
  const match = /filename="([^"]{1,120})"/.exec(header ?? "");
  return match && EXPORT_FILENAME_RE.test(match[1]) ? match[1] : "site.zip";
}
