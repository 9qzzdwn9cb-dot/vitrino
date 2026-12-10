/**
 * Règles SMS (GSM-7, segments). Fonctions pures, utilisables côté client et serveur.
 * Miroir EXACT du module backend : toute modification doit être faite des deux côtés.
 */

export const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
/** Caractères de la table étendue : 2 septets chacun. */
export const GSM7_EXTENDED = "^{}\\[~]|€";

export const MAX_SEGMENTS = 2;
export const MAX_SEPTETS = 306;

const BASIC = new Set(GSM7_BASIC);
const EXTENDED = new Set(GSM7_EXTENDED);

const REPLACEMENTS: Record<string, string> = {
  â: "a", ê: "e", î: "i", ô: "o", û: "u", ë: "e", ï: "i", ÿ: "y", ç: "c", á: "a", í: "i", ó: "o", ú: "u",
  À: "A", Â: "A", È: "E", Ê: "E", Ë: "E", Î: "I", Ï: "I", Ô: "O", Û: "U", Ù: "U", Ÿ: "Y",
  œ: "oe", Œ: "OE",
  "’": "'", "‘": "'", "‚": "'", "′": "'",
  "“": '"', "”": '"', "„": '"', "«": '"', "»": '"',
  "–": "-", "—": "-", "―": "-",
  "…": "...",
  " ": " ", " ": " ", " ": " ",
};

/** Remplace les caractères hors alphabet GSM-7 par leur équivalent simple. */
export function toGsm7(text: string): string {
  // Espace insécable collé aux guillemets français : « x » -> "x"
  const trimmed = text.replace(/«[    ]*/g, "«").replace(/[    ]*»/g, "»");
  let out = "";
  for (const ch of trimmed) out += REPLACEMENTS[ch] ?? ch;
  return out;
}

export function isGsm7(text: string): boolean {
  for (const ch of text) if (!BASIC.has(ch) && !EXTENDED.has(ch)) return false;
  return true;
}

/** Premier caractère hors alphabet, ou null. */
export function firstInvalidChar(text: string): string | null {
  for (const ch of text) if (!BASIC.has(ch) && !EXTENDED.has(ch)) return ch;
  return null;
}

/** Longueur en septets (caractères étendus : 2). Hors GSM-7 : nombre de caractères. */
export function septets(text: string): number {
  let n = 0;
  for (const ch of text) n += EXTENDED.has(ch) ? 2 : 1;
  return n;
}

/** Nombre de SMS facturés (GSM-7 : 160/153 septets ; sinon Unicode : 70/67). */
export function smsSegments(text: string): number {
  if (isGsm7(text)) {
    const n = septets(text);
    return n <= 160 ? 1 : Math.ceil(n / 153);
  }
  const length = text.length; // unités UTF-16, comme le backend
  return length <= 70 ? 1 : Math.ceil(length / 67);
}

/** Fin imposée reconstruite pour les anciens brouillons sans `footer`. */
export function defaultFooter(sender: string, brand: string): string {
  return toGsm7(`${sender}, ${brand} - numéro trouvé sur votre fiche Google. Répondez STOP pour ne plus recevoir de message.`);
}

/** Message tel qu'il partira : corps (converti GSM-7) + lien de démo + fin imposée. */
export function composeMessage(body: string, demoUrl: string, footer: string): string {
  return `${toGsm7(body.trim())}\n${demoUrl}\n${footer}`;
}
