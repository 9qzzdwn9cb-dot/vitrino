/**
 * Demande de parrainage à J+30 pour un client ACTIVE : module PUR, testable sans serveur.
 * Les jours sont ceux de Paris. Aucun chiffre n'est deviné : une lecture en erreur omet la phrase des chiffres.
 */
import { addDays, daysBetween, parisToday } from "./site-extras.ts";
import type { TodayAction } from "./today.ts";

/** Premier jour où la demande est proposée (J+30 inclus). */
export const REFERRAL_FROM_DAY = 30;
/** Dernier jour où « Aujourd'hui » la rappelle (J+60 inclus). */
export const REFERRAL_TODAY_UNTIL_DAY = 60;
/** Seuil de visites (30 derniers jours) sous lequel les chiffres ne sont pas cités. */
export const REFERRAL_MIN_VISITS = 20;
/** Fenêtre des chiffres : aujourd'hui et les 29 jours précédents. */
export const REFERRAL_STATS_DAYS = 30;

/** Jours de Paris écoulés depuis le premier passage en ACTIVE ; null si la date est absente ou illisible. */
export function daysSinceClient(sinceIso: string | null, now: Date): number | null {
  if (!sinceIso) return null;
  const since = new Date(sinceIso);
  if (Number.isNaN(since.getTime())) return null;
  return daysBetween(parisToday(since), parisToday(now));
}

/** Premier jour (Paris) où la demande est proposée, « YYYY-MM-DD » ; null si la date client est inconnue. */
export function referralAvailableOn(sinceIso: string | null): string | null {
  if (!sinceIso) return null;
  const since = new Date(sinceIso);
  return Number.isNaN(since.getTime()) ? null : addDays(parisToday(since), REFERRAL_FROM_DAY);
}

export type ReferralInput = {
  status: string;
  /** Premier passage en ACTIVE (ISO) ; null = inconnu. */
  sinceIso: string | null;
  optedOut: boolean;
  /** Liste d'opposition illisible : échec fermé. */
  dncUnreadable: boolean;
  sent: boolean;
  now: Date;
};

/** La demande peut être montrée (carte de la fiche) : tout sauf « déjà envoyée ». */
export function isReferralVisible(i: ReferralInput): boolean {
  if (i.status !== "ACTIVE" || i.optedOut || i.dncUnreadable) return false;
  const days = daysSinceClient(i.sinceIso, i.now);
  return days !== null && days >= REFERRAL_FROM_DAY;
}

/** À envoyer : visible et pas encore marquée envoyée. */
export function isReferralEligible(i: ReferralInput): boolean {
  return !i.sent && isReferralVisible(i);
}

/** « Aujourd'hui » : éligible entre J+30 et J+60 inclus. */
export function isReferralTodayDue(i: ReferralInput): boolean {
  const days = daysSinceClient(i.sinceIso, i.now);
  return isReferralEligible(i) && days !== null && days <= REFERRAL_TODAY_UNTIL_DAY;
}

export type ReferralMessageInput = {
  /** Jours de Paris depuis le passage en ACTIVE. */
  days: number;
  /** Visites des 30 derniers jours ; null = lecture en erreur (phrase omise). */
  visits: number | null;
  /** Clics « appeler » des 30 derniers jours ; null ou 0 = omis. */
  calls: number | null;
  brandName: string;
};

export function buildReferralMessage({ days, visits, calls, brandName }: ReferralMessageInput): string {
  const since = days >= REFERRAL_TODAY_UNTIL_DAY ? "depuis plus d'un mois" : "depuis un mois";
  const parts = [`Bonjour, votre site est en ligne ${since}, merci de votre confiance !`];
  if (visits !== null && visits >= REFERRAL_MIN_VISITS) {
    const called = calls !== null && calls > 0 ? ` et ${calls} ${calls === 1 ? "personne a cliqué" : "personnes ont cliqué"} pour vous appeler` : "";
    parts.push(`Ces ${REFERRAL_STATS_DAYS} derniers jours, il a reçu ${visits} ${visits === 1 ? "visite" : "visites"}${called}.`);
  }
  parts.push(`Si vous connaissez un commerçant du quartier qui aurait besoin d'un site, n'hésitez pas à lui transmettre mon numéro. — ${brandName}`);
  return parts.join(" ");
}

/** Libellé de l'action « Aujourd'hui » (singulier/pluriel). */
export function referralActionLabel(count: number): string {
  return count === 1 ? "Demande de parrainage à envoyer (1)" : `Demandes de parrainage à envoyer (${count})`;
}

export type ReferralClient = { id: string; name: string };

/** Action « Aujourd'hui » : une seule, tant qu'au moins une demande reste à envoyer. */
export function referralActions(due: ReferralClient[], now: Date): TodayAction[] {
  if (due.length === 0) return [];
  const sorted = [...due].sort((a, b) => a.name.localeCompare(b.name, "fr") || a.id.localeCompare(b.id));
  return [
    {
      kind: "REFERRAL",
      key: "referral-requests",
      businessId: null,
      businessName: referralActionLabel(sorted.length),
      href: `/commerces/${sorted[0].id}`,
      at: now.toISOString(),
      detail: null,
      links: sorted.map((c) => ({ label: c.name, href: `/commerces/${c.id}` })),
    },
  ];
}
