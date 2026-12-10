/**
 * Suppression programmée des données d'un site (module PUR : testable avec `node --test`).
 * Contrat identique au script backend quotidien : 30 jours après la fin de l'essai (essai de 7 jours -> J+38 après
 * le début) ou 30 jours après la fin du contrat (CHURNED). Échéance = minuit de Paris qui ouvre ce jour.
 */
import { parisDayOf } from "./radar.ts";
import { dateInWords } from "./trial-report.ts";

export const TRIAL_SITE_DELETION_DAY = 38;
export const CHURNED_SITE_DELETION_DAY = 30;
export const SITE_DELETION_WARNING_DAYS = 3;

const HOUR_MS = 3_600_000;

/** Instant du minuit de Paris qui ouvre `day` (YYYY-MM-DD) : tient compte du changement d'heure. */
function parisMidnight(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const utcMidnight = Date.UTC(y, m - 1, d);
  // Paris = UTC+1 (hiver) ou UTC+2 (été) : minuit local tombe à 23h ou 22h UTC la veille.
  for (const offset of [2, 1]) {
    const t = utcMidnight - offset * HOUR_MS;
    if (parisDayOf(new Date(t)) === day && parisDayOf(new Date(t - 1)) !== day) return new Date(t);
  }
  return new Date(utcMidnight - HOUR_MS); // inatteignable pour Europe/Paris
}

/** Échéance de suppression des données du site, ou null (autre statut, date absente ou invalide). */
export function siteDeletionDue(status: string, statusChangedAtIso: string | null | undefined): Date | null {
  const days = status === "TRIAL" ? TRIAL_SITE_DELETION_DAY : status === "CHURNED" ? CHURNED_SITE_DELETION_DAY : null;
  if (days === null || !statusChangedAtIso || Number.isNaN(Date.parse(statusChangedAtIso))) return null;
  const [y, m, d] = parisDayOf(new Date(statusChangedAtIso)).split("-").map(Number);
  return parisMidnight(new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10));
}

export type SiteDeletionInfo = {
  due: Date;
  /** Jour de Paris de l'échéance (YYYY-MM-DD). */
  dueDay: string;
  /** Jours entiers de Paris restants (0 = aujourd'hui, négatif = dépassée). */
  daysLeft: number;
  overdue: boolean;
  /** « 3 décembre » */
  dueInWords: string;
};

function dayNumber(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}

export function siteDeletionInfo(status: string, statusChangedAtIso: string | null | undefined, now: Date): SiteDeletionInfo | null {
  const due = siteDeletionDue(status, statusChangedAtIso);
  if (!due) return null;
  const dueDay = parisDayOf(due);
  return {
    due,
    dueDay,
    daysLeft: dayNumber(dueDay) - dayNumber(parisDayOf(now)),
    overdue: now.getTime() >= due.getTime(),
    dueInWords: dateInWords(dueDay),
  };
}

/** Détail de l'action « Aujourd'hui » : null si l'échéance dépasse l'avertissement. */
export function siteDeletionActionDetail(info: SiteDeletionInfo): string | null {
  if (info.overdue) return "suppression en attente";
  if (info.daysLeft > SITE_DELETION_WARNING_DAYS) return null;
  return `dans ${info.daysLeft} j (le ${info.dueInWords})`;
}

/** Anciens clients (miroir de backend/scripts/purge_clients.py) : archive de preuve à 3 ans, fiche supprimée à 5 ans,
 * comptés depuis le passage en CHURNED. */
export const EX_CLIENT_ARCHIVE_YEARS = 3;
export const EX_CLIENT_DELETE_YEARS = 5;

const longDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });

/** 29 février + N ans -> 1er mars : même jour que la purge (months_before ramène « maintenant » au 28 février, qui ne
 * couvre pas encore une fin au 29). */
function plusYears(date: Date, years: number): Date {
  const out = new Date(date.getTime());
  out.setUTCFullYear(out.getUTCFullYear() + years);
  return out;
}

/** Phrase de conservation d'un ancien client, ou null (autre statut, date absente ou invalide). */
export function exClientRetentionText(status: string, statusChangedAtIso: string | null | undefined, now: Date): string | null {
  if (status !== "CHURNED" || !statusChangedAtIso || Number.isNaN(Date.parse(statusChangedAtIso))) return null;
  const ended = new Date(statusChangedAtIso);
  const archive = plusYears(ended, EX_CLIENT_ARCHIVE_YEARS);
  const removal = plusYears(ended, EX_CLIENT_DELETE_YEARS);
  if (now >= removal) return "Suppression de la fiche en attente (prochaine purge quotidienne)";
  if (now >= archive) {
    return `Archive de preuve depuis le ${longDate.format(archive)} : ne plus prospecter ce commerce. Fiche supprimée le ${longDate.format(removal)}.`;
  }
  return `Ancien client depuis le ${longDate.format(ended)} : relance commerciale possible jusqu’au ${longDate.format(archive)}, puis archive de preuve (relances, faits mémorisés et contact supprimés). Fiche supprimée le ${longDate.format(removal)}.`;
}
