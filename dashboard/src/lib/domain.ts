/** Normalisation d'un nom de domaine saisi par le fondateur. Pur (testable avec node --test). */

export type DomainResult = { ok: true; apex: string; canonical: string } | { ok: false; message: string };

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** Extensions à deux niveaux acceptées (même liste que backend/core/domains.py). */
const SECOND_LEVEL_SUFFIXES = new Set(["co.uk", "org.uk", "me.uk", "asso.fr", "com.fr", "nom.fr", "tm.fr", "com.es", "com.pt"]);
const TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/** `https://WWW.Boulangerie-Martin.fr:443/accueil.` -> `{ apex: "boulangerie-martin.fr", canonical: "www.boulangerie-martin.fr" }` */
export function normalizeDomain(raw: string, reserved: string[]): DomainResult {
  let value = raw.trim().toLowerCase();
  if (!value) return { ok: false, message: "Saisissez un nom de domaine." };
  if (/[^\u0000-\u007f]/.test(value)) {
    return { ok: false, message: "Les caractères accentués ne sont pas acceptés : saisissez la forme punycode (xn--…)." };
  }
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  value = value.replace(/[/?#].*$/, "");
  value = value.replace(/^[^@]*@/, "");
  value = value.replace(/:\d+$/, "");
  value = value.replace(/\.+$/, "");
  value = value.replace(/^(?:www\.)+/, "");

  if (!value) return { ok: false, message: "Saisissez un nom de domaine." };
  if (value.length > 253) return { ok: false, message: "Ce nom de domaine est trop long." };
  if (value === "localhost" || value.endsWith(".localhost")) return { ok: false, message: "localhost n'est pas un domaine de client." };
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value) || value.includes(":") || value.startsWith("[")) {
    return { ok: false, message: "Saisissez un nom de domaine, pas une adresse IP." };
  }
  const labels = value.split(".");
  if (labels.length < 2) return { ok: false, message: "Il manque l'extension (par exemple .fr ou .com)." };
  if (!labels.every((label) => LABEL_RE.test(label)) || !TLD_RE.test(labels[labels.length - 1])) {
    return { ok: false, message: "Nom de domaine invalide (lettres, chiffres et tirets uniquement)." };
  }
  const maxLabels = SECOND_LEVEL_SUFFIXES.has(labels.slice(-2).join(".")) ? 3 : 2;
  if (labels.length > maxLabels) {
    return { ok: false, message: "Saisissez le domaine principal (ex. martin.fr), sans sous-domaine." };
  }
  for (const r of reserved) {
    const reservedDomain = r.trim().toLowerCase().replace(/^www\./, "");
    if (reservedDomain && (value === reservedDomain || value.endsWith(`.${reservedDomain}`))) {
      return { ok: false, message: `${reservedDomain} est réservé à la marque : ce n'est pas un domaine de client.` };
    }
  }
  return { ok: true, apex: value, canonical: `www.${value}` };
}
