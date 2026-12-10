/** Bilan d'essai à envoyer au commerçant (module pur, testable sans serveur). */

export type TrialReportInput = {
  businessName: string;
  /** Début d'essai, jour de Paris au format YYYY-MM-DD. */
  since: string;
  visits: number;
  calls: number;
  directions: number;
  bookings: number;
  contacts: number;
  quotes: number;
};

export const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

/** « 2026-11-20 » → « 20 novembre » (« 1er » pour le premier du mois). */
export function dateInWords(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const day = Number(match[3]);
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return iso;
  return `${day === 1 ? "1er" : day} ${month}`;
}

export function joinList(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} et ${parts[parts.length - 1]}`;
}

export function buildTrialReport(input: TrialReportInput): { text: string; weak: boolean } {
  const { since, visits, calls, directions, bookings, contacts, quotes } = input;
  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  const parts: string[] = [];
  if (visits > 0) parts.push(`${visits} ${plural(visits, "visite", "visites")}`);
  if (calls > 0) parts.push(`${calls} ${plural(calls, "personne a cliqué", "personnes ont cliqué")} pour vous appeler`);
  if (directions > 0) parts.push(`${directions} ${plural(directions, "a", "ont")} demandé l'itinéraire`);
  if (bookings > 0) parts.push(`${bookings} ${plural(bookings, "a", "ont")} cliqué pour réserver`);
  if (contacts > 0) parts.push(`${contacts} ${plural(contacts, "a", "ont")} enregistré votre contact`);
  if (quotes > 0) parts.push(`${quotes} ${plural(quotes, "demande de devis est arrivée", "demandes de devis sont arrivées")}`);

  const intro = `Bonjour, depuis la mise en ligne de votre site le ${dateInWords(since)}`;
  const text =
    parts.length === 0
      ? `${intro}, aucune visite n'a encore été enregistrée.`
      : `${intro} : ${joinList(parts)}.`;
  return { text, weak: visits < 5 };
}
