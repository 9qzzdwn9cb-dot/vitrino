/**
 * Section Clients (étape 72) : vue d'ensemble par fiche et risque de résiliation.
 * Module PUR (imports relatifs avec extension) : déterministe, sans IA ni score chiffré, `now` en paramètre.
 * Une donnée `null` = indisponible : la règle correspondante ne se déclenche jamais (aucun faux zéro).
 */
import { sortClients, type ClientRow } from "./clients.ts";
import { formatParisDate } from "./paris-date.ts";
import { addDays, daysBetween, parisToday } from "./site-extras.ts";

/** Seuils des règles de risque. */
export const CLIENT_DAYS_FOR_CLICK_RULE = 30;
export const NO_CLICK_WINDOW_DAYS = 30;
export const TRIAL_NO_VISIT_FROM_DAY = 4;
export const NO_VISIT_WINDOW_DAYS = 3;
export const ESSENTIAL_MODIFICATION_QUOTA = 1;
export const LOW_VISITS_30D = 20;
export const ACTIVITY_DAYS = 30;

export type RiskLevel = "élevé" | "à surveiller";
export type Risk = { level: RiskLevel | null; reasons: string[] };

export type Activity = {
  visits30: number;
  calls: number;
  directions: number;
  bookings: number;
  /** Tous les clics des 30 jours (appels, itinéraires, réservations, contacts). */
  clicks30: number;
};

export type DomainInfo = { domain: string | null; confirmedAt: string | null };

export type OverviewInput = {
  status: ClientRow["status"];
  plan: "ESSENTIEL" | "PREMIUM" | null;
  /** Jour d'essai ; null hors essai ou inconnu. */
  trialDay: number | null;
  /** Premier passage en ACTIVE (ISO) ; null = inconnu. */
  clientSince: string | null;
  /** Visites des 30 derniers jours de Paris ; null = indisponible. */
  visits30: number | null;
  /** Visites des 3 derniers jours de Paris ; null = indisponible. */
  visitsLast3: number | null;
  /** Clics ; null = indisponible. */
  clicks: Omit<Activity, "visits30"> | null;
  /** Modifications du mois de Paris courant ; null = indisponible. */
  modifications: number | null;
  /** Délais promis : ouverts et en retard ; null = backend injoignable. */
  commitments: { open: number; late: number } | null;
  /** Bilan du mois résumé envoyé ? null = indisponible. */
  reportSent: boolean | null;
  domain: DomainInfo | null;
};

const plural = (n: number, one: string, many: string): string => `${n} ${n > 1 ? many : one}`;

/** Jours entiers depuis le premier passage en ACTIVE (jours de Paris) ; null si inconnu. */
export function clientAgeDays(clientSince: string | null, now: Date): number | null {
  if (!clientSince || Number.isNaN(Date.parse(clientSince))) return null;
  return daysBetween(parisToday(new Date(clientSince)), parisToday(now));
}

export function isEssentiel(plan: OverviewInput["plan"]): boolean {
  return plan !== "PREMIUM";
}

export function riskOf(input: OverviewInput, now: Date): Risk {
  const high: string[] = [];
  const watch: string[] = [];
  const isClient = input.status === "ACTIVE" || input.status === "PAST_DUE";
  const age = isClient ? clientAgeDays(input.clientSince, now) : null;
  const oldClient = age !== null && age >= CLIENT_DAYS_FOR_CLICK_RULE;

  if (input.status === "PAST_DUE") high.push("Paiement en échec");
  if (input.commitments && input.commitments.late > 0) high.push(`${plural(input.commitments.late, "délai en retard", "délais en retard")}`);
  if (isClient && oldClient && input.clicks && input.clicks.clicks30 === 0) high.push(`Aucun clic depuis ${NO_CLICK_WINDOW_DAYS} jours`);

  if (input.status === "TRIAL" && input.trialDay !== null && input.trialDay >= TRIAL_NO_VISIT_FROM_DAY && input.visitsLast3 === 0) {
    watch.push(`Essai sans visite depuis ${NO_VISIT_WINDOW_DAYS} jours`);
  }
  if (isClient && isEssentiel(input.plan) && input.modifications !== null && input.modifications > ESSENTIAL_MODIFICATION_QUOTA) watch.push("Quota de modifications dépassé");
  if (isClient && oldClient && input.visits30 !== null && input.visits30 < LOW_VISITS_30D) watch.push(`Moins de ${LOW_VISITS_30D} visites sur ${ACTIVITY_DAYS} jours`);

  if (high.length > 0) return { level: "élevé", reasons: [...high, ...watch] };
  if (watch.length > 0) return { level: "à surveiller", reasons: watch };
  return { level: null, reasons: [] };
}

/** Une donnée utile à la fiche manque (jamais un risque : affichage discret à part). */
export function isIncomplete(input: OverviewInput): boolean {
  const isClient = input.status === "ACTIVE" || input.status === "PAST_DUE";
  return (
    input.commitments === null ||
    input.modifications === null ||
    input.visits30 === null ||
    input.clicks === null ||
    input.domain === null ||
    (isClient && input.reportSent === null)
  );
}

// ---------- Libellés ----------

export type DomainState = "NONE" | "PENDING" | "ACTIVE";

export function domainState(domain: DomainInfo): DomainState {
  if (!domain.domain?.trim()) return "NONE";
  return domain.confirmedAt ? "ACTIVE" : "PENDING";
}

export function domainLabel(domain: DomainInfo | null): string {
  if (!domain) return "Domaine indisponible";
  const state = domainState(domain);
  if (state === "NONE") return "Aucun domaine";
  const name = (domain.domain ?? "").trim();
  if (state === "PENDING") return `${name} — redirection non confirmée`;
  const date = domain.confirmedAt ? formatParisDate(domain.confirmedAt) : null;
  return date ? `${name} — redirection active depuis le ${date}` : `${name} — redirection active`;
}

export function planLabel(plan: OverviewInput["plan"]): string {
  return plan === "PREMIUM" ? "Premium" : "Essentiel";
}

/** « Essentiel · client depuis le 03/11/2026 » ; essai : « Essentiel · essai J+3 ». Aucun montant. */
export function subscriptionLabel(input: Pick<OverviewInput, "status" | "plan" | "trialDay" | "clientSince">): string {
  const parts = [planLabel(input.plan)];
  if (input.status === "TRIAL") {
    if (input.trialDay !== null) parts.push(`essai J+${input.trialDay}`);
  } else {
    const date = input.clientSince ? formatParisDate(input.clientSince) : null;
    if (date) parts.push(`client depuis le ${date}`);
  }
  return parts.join(" · ");
}

/** Demandes : « 1 / 1 modification », « 2 / 1 modifications — quota dépassé » (Essentiel), « 3 modifications » (Premium). */
export function modificationsLabel(plan: OverviewInput["plan"], count: number | null): string {
  if (count === null) return "Modifications indisponibles";
  if (!isEssentiel(plan)) return plural(count, "modification ce mois-ci", "modifications ce mois-ci");
  const base = `${count} / ${ESSENTIAL_MODIFICATION_QUOTA} ${count > 1 ? "modifications" : "modification"} ce mois-ci`;
  return count > ESSENTIAL_MODIFICATION_QUOTA ? `${base} — quota dépassé` : base;
}

export function commitmentsLabel(c: OverviewInput["commitments"]): string {
  if (!c) return "Délais indisponibles";
  if (c.open === 0) return "Aucun délai en cours";
  const open = plural(c.open, "délai en cours", "délais en cours");
  return c.late > 0 ? `${open} dont ${c.late} en retard` : open;
}

export function reportLabel(monthLabel: string, sent: boolean | null): string {
  if (sent === null) return `Bilan de ${monthLabel} indisponible`;
  return sent ? `Bilan de ${monthLabel} envoyé` : `Bilan de ${monthLabel} à envoyer`;
}

/** « 412 visites · 23 appels · 15 itinéraires · 4 réservations » : valeurs à 0 omises sauf les visites. */
export function activityLabel(a: Activity): string {
  const parts = [plural(a.visits30, "visite", "visites")];
  if (a.calls > 0) parts.push(plural(a.calls, "appel", "appels"));
  if (a.directions > 0) parts.push(plural(a.directions, "itinéraire", "itinéraires"));
  if (a.bookings > 0) parts.push(plural(a.bookings, "réservation", "réservations"));
  return parts.join(" · ");
}

// ---------- Tri et totaux ----------

const LEVEL_RANK: Record<RiskLevel | "none", number> = { élevé: 0, "à surveiller": 1, none: 2 };

/** PAST_DUE d'abord, puis risque élevé, puis à surveiller, puis l'ordre de `sortClients`. */
export function sortByRisk<T extends ClientRow & { risk: Risk }>(rows: readonly T[]): T[] {
  const key = (r: T): [number, number] => [r.status === "PAST_DUE" ? 0 : 1, LEVEL_RANK[r.risk.level ?? "none"]];
  return sortClients(rows).sort((a, b) => {
    const [a0, a1] = key(a);
    const [b0, b1] = key(b);
    return a0 - b0 || a1 - b1;
  });
}

export type Totals = { trials: number; clients: number; pastDue: number; highRisk: number };

export function totals(rows: readonly { status: ClientRow["status"]; risk: Risk }[]): Totals {
  return {
    trials: rows.filter((r) => r.status === "TRIAL").length,
    clients: rows.filter((r) => r.status === "ACTIVE").length,
    pastDue: rows.filter((r) => r.status === "PAST_DUE").length,
    highRisk: rows.filter((r) => r.risk.level === "élevé").length,
  };
}

export function totalsLabel(t: Totals): string {
  return [plural(t.trials, "essai", "essais"), plural(t.clients, "client", "clients"), plural(t.pastDue, "impayé", "impayés")].join(" · ");
}

export const highRiskLabel = (n: number): string => `${n} à risque élevé`;

/** Fenêtre de lecture de l'activité : [aujourd'hui - 29, aujourd'hui] en jours de Paris. */
export function activityRange(now: Date): { from: string; to: string; last3From: string } {
  const to = parisToday(now);
  return { from: addDays(to, -(ACTIVITY_DAYS - 1)), to, last3From: addDays(to, -(NO_VISIT_WINDOW_DAYS - 1)) };
}
