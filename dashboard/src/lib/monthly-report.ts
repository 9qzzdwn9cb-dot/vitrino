/**
 * Bilan mensuel des clics à copier pour un client (ACTIVE / PAST_DUE) : module PUR, testable sans serveur.
 * Les mois sont ceux de Paris (« YYYY-MM »). Aucune donnée n'est inventée : une comparaison absente reste absente.
 */
import { addDays, parisToday } from "./site-extras.ts";
import { joinList, MONTHS } from "./trial-report.ts";
import type { TodayAction } from "./today.ts";

export const REPORT_STATUSES = ["ACTIVE", "PAST_DUE"] as const;
export const WEAK_VISITS = 20;

export type ReportMonth = {
  /** Mois résumé, « YYYY-MM ». */
  month: string;
  /** Premier jour du mois résumé (inclus), « YYYY-MM-01 ». */
  start: string;
  /** Premier jour du mois suivant (exclu). */
  end: string;
  /** Mois précédent le mois résumé. */
  prevMonth: string;
  prevStart: string;
};

const firstOfNext = (start: string): string => addDays(`${start.slice(0, 7)}-28`, 4).slice(0, 8) + "01";
const firstOfPrev = (start: string): string => addDays(start, -1).slice(0, 8) + "01";

/** Mois de Paris précédant le jour de Paris courant (au 1er décembre : novembre). */
export function reportMonth(now: Date): ReportMonth {
  const today = parisToday(now);
  const start = firstOfPrev(`${today.slice(0, 7)}-01`);
  const prevStart = firstOfPrev(start);
  return { month: start.slice(0, 7), start, end: firstOfNext(start), prevMonth: prevStart.slice(0, 7), prevStart };
}

/** « 2026-11 » → « novembre » (null si illisible). */
export function monthName(month: string): string | null {
  const match = /^\d{4}-(0[1-9]|1[0-2])$/.exec(month);
  return match ? (MONTHS[Number(match[1]) - 1] ?? null) : null;
}

/** Instant UTC du minuit de Paris d'un jour « YYYY-MM-DD » (gère l'heure d'été et d'hiver). */
export function parisMidnightUtc(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const base = Date.UTC(y, m - 1, d);
  for (const offsetHours of [2, 1]) {
    const t = new Date(base - offsetHours * 3_600_000);
    if (parisToday(t) === day && parisToday(new Date(t.getTime() - 1)) !== day) return t;
  }
  throw new Error(`Jour de Paris invalide : ${day}`);
}

/**
 * Le site était-il en ligne tout le mois précédent ? Oui seulement si le début de l'essai (premier passage
 * en TRIAL connu, status_history) est connu et au plus tard à minuit de Paris du 1er jour de ce mois.
 * Information absente ou illisible : non (aucune comparaison inventée).
 */
export function onlineAllOfMonth(onlineSinceIso: string | null, monthStart: string): boolean {
  if (!onlineSinceIso) return false;
  const since = Date.parse(onlineSinceIso);
  return Number.isFinite(since) && since <= parisMidnightUtc(monthStart).getTime();
}

export type ReportCounts = { visits: number; calls: number; directions: number; bookings: number; contacts: number; quotes: number };
export const EMPTY_COUNTS: ReportCounts = { visits: 0, calls: 0, directions: 0, bookings: 0, contacts: 0, quotes: 0 };

export type MonthlyReportInput = ReportCounts & {
  /** « novembre » */
  monthLabel: string;
  /** « octobre » ; null = pas de comparaison. */
  prevMonthLabel: string | null;
  /** Visites du mois précédent ; null = pas de comparaison. */
  prevVisits: number | null;
  brandName: string;
};

export function buildMonthlyReport(input: MonthlyReportInput): { text: string; weak: boolean } {
  const { visits, calls, directions, bookings, contacts, quotes, monthLabel, prevMonthLabel, prevVisits, brandName } = input;
  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  const parts: string[] = [];
  if (visits > 0) {
    const compare = prevVisits !== null && prevMonthLabel ? ` (contre ${prevVisits} en ${prevMonthLabel})` : "";
    parts.push(`${visits} ${plural(visits, "visite", "visites")}${compare}`);
  }
  if (calls > 0) parts.push(`${calls} ${plural(calls, "personne a cliqué", "personnes ont cliqué")} pour vous appeler`);
  if (directions > 0) parts.push(`${directions} ${plural(directions, "a", "ont")} demandé l'itinéraire`);
  if (bookings > 0) parts.push(`${bookings} ${plural(bookings, "a", "ont")} cliqué pour réserver`);
  if (contacts > 0) parts.push(`${contacts} ${plural(contacts, "a", "ont")} enregistré votre contact`);
  if (quotes > 0) parts.push(`${quotes} ${plural(quotes, "demande de devis est arrivée", "demandes de devis sont arrivées")}`);

  const body =
    parts.length === 0
      ? `Bonjour, voici le bilan de votre site : en ${monthLabel}, aucune visite n'a été enregistrée.`
      : `Bonjour, voici le bilan de votre site en ${monthLabel} : ${joinList(parts)}.`;
  const closing = visits > 0 || parts.length > 0 ? " Merci de votre confiance !" : "";
  return { text: `${body}${closing} — ${brandName}`, weak: visits < WEAK_VISITS };
}

export type ReportClient = { id: string; name: string };

/** Clients dont le bilan du mois n'est pas encore marqué envoyé (ordre alphabétique stable). */
export function pendingClients(clients: ReportClient[], sentIds: ReadonlySet<string>): ReportClient[] {
  return clients.filter((c) => !sentIds.has(c.id)).sort((a, b) => a.name.localeCompare(b.name, "fr") || a.id.localeCompare(b.id));
}

/** Action « Aujourd'hui » : une seule, tant qu'au moins un bilan reste à envoyer. */
export function monthlyReportActions(pending: ReportClient[], month: string, now: Date): TodayAction[] {
  const label = monthName(month);
  if (!label || pending.length === 0) return [];
  return [
    {
      kind: "MONTHLY_REPORT",
      key: `monthly-report-${month}`,
      businessId: null,
      businessName: `Bilans de ${label} à envoyer (${pending.length})`,
      href: `/commerces/${pending[0].id}`,
      at: now.toISOString(),
      detail: null,
      links: pending.map((c) => ({ label: c.name, href: `/commerces/${c.id}` })),
    },
  ];
}
