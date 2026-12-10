import type { SiteConfig } from "@/lib/site-config";

/**
 * Dates du bandeau d'annonce, toujours en heure de Paris (jour calendaire `YYYY-MM-DD`).
 * Fonctions pures : l'instant courant est passé en paramètre.
 */
type Banner = NonNullable<SiteConfig["flashBanner"]>;

const PARIS = "Europe/Paris";

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: PARIS, year: "numeric", month: "2-digit", day: "2-digit" });
const clockFormat = new Intl.DateTimeFormat("en-GB", { timeZone: PARIS, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Jour calendaire de Paris à cet instant. */
export function parisToday(now: Date): string {
  return dayFormat.format(now);
}

/** Ajoute des jours à une date `YYYY-MM-DD` (calcul en UTC, sans effet d'heure d'été). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Le bandeau est affiché si aujourd'hui (Paris) ∈ [startsOn ?? -∞, endsOn]. */
export function isBannerActive(banner: Banner, now: Date): boolean {
  const today = parisToday(now);
  if (banner.startsOn && today < banner.startsOn) return false;
  return today <= banner.endsOn;
}

/** Instant (ms) du minuit de Paris qui ouvre ce jour, en tenant compte du changement d'heure. */
export function parisMidnight(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  for (const offsetHours of [1, 2]) {
    const instant = new Date(Date.UTC(y, m - 1, d, -offsetHours));
    if (dayFormat.format(instant) === date && clockFormat.format(instant) === "00:00") return instant.getTime();
  }
  return Date.UTC(y, m - 1, d, -1); // inatteignable pour Europe/Paris ; repli UTC+1
}

/**
 * Secondes avant le prochain changement d'état du bandeau (apparition à minuit de `startsOn`,
 * disparition à minuit du lendemain de `endsOn`), ou null s'il est déjà terminé.
 */
export function secondsUntilBannerChange(banner: Banner, now: Date): number | null {
  const today = parisToday(now);
  let boundary: string;
  if (banner.startsOn && today < banner.startsOn) boundary = banner.startsOn;
  else if (today <= banner.endsOn) boundary = addDays(banner.endsOn, 1);
  else return null;
  return Math.max(1, Math.ceil((parisMidnight(boundary) - now.getTime()) / 1000));
}
