/** Messages de contact de l'agence : logique pure, sûre côté client (aucun accès base). */

export const CONTACT_STATUSES = ["NEW", "HANDLED", "SPAM"] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];
export const CONTACT_STATUS_LABELS: Record<ContactStatus, string> = { NEW: "Nouveau", HANDLED: "Traité", SPAM: "Spam" };

export type ContactRequest = {
  id: string;
  createdAt: string;
  name: string;
  businessName: string | null;
  phone: string | null;
  email: string | null;
  message: string;
  status: ContactStatus;
  handledAt: string | null;
};

export const isContactStatus = (value: string): value is ContactStatus => (CONTACT_STATUSES as readonly string[]).includes(value);

/** Nouveaux d'abord, puis du plus récent au plus ancien. Ne modifie pas la liste d'entrée. */
export function sortContacts(items: readonly ContactRequest[]): ContactRequest[] {
  return [...items].sort((a, b) => {
    if ((a.status === "NEW") !== (b.status === "NEW")) return a.status === "NEW" ? -1 : 1;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

export const countNewContacts = (items: readonly { status: string }[]): number => items.filter((i) => i.status === "NEW").length;

/** Lien `tel:` : chiffres et « + » initial seulement ; null si le numéro est inexploitable. */
export function telHref(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/[^\d]/g, "");
  if (digits.length < 6) return null;
  return `tel:${phone.trim().startsWith("+") ? "+" : ""}${digits}`;
}

/** Lien `mailto:` ; null si l'adresse n'a pas une forme plausible. */
export function mailHref(email: string | null): string | null {
  if (!email) return null;
  const value = email.trim();
  return /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/.test(value) ? `mailto:${encodeURIComponent(value).replace(/%40/g, "@")}` : null;
}

export function newContactsLabel(count: number): string {
  return `${count} nouveau${count > 1 ? "x" : ""} message${count > 1 ? "s" : ""} de contact`;
}
