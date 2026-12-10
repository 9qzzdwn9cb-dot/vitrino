/**
 * Fenêtre d'envoi des SMS de premier contact (CLAUDE.md §8) : du lundi au vendredi,
 * 9h00 ≤ heure < 19h00, heure de Paris, hors jours fériés français.
 * Module PUR, sans import : testable avec `node --test`.
 * La logique des jours fériés est une copie de site-template/src/lib/opening-hours.ts.
 */

export const WINDOW_START_HOUR = 9;
export const WINDOW_END_HOUR = 19;

function easterSunday(year: number): { m: number; d: number } {
  // Algorithme de Meeus/Jones/Butcher (calendrier grégorien).
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const mm = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * mm + 114) / 31);
  const day = ((h + l - 7 * mm + 114) % 31) + 1;
  return { m: month, d: day };
}

/** Jour férié français (m : 1-12). Fêtes fixes + lundi de Pâques, Ascension, lundi de Pentecôte. */
export function isFrenchPublicHoliday(y: number, m: number, d: number): boolean {
  const fixed = [
    [1, 1],
    [5, 1],
    [5, 8],
    [7, 14],
    [8, 15],
    [11, 1],
    [11, 11],
    [12, 25],
  ];
  if (fixed.some(([fm, fd]) => fm === m && fd === d)) return true;
  const easter = easterSunday(y);
  const target = Date.UTC(y, m - 1, d);
  return [1, 39, 50].some((offset) => Date.UTC(y, easter.m - 1, easter.d + offset) === target);
}

type Wall = { y: number; m: number; d: number; hour: number; minute: number };

const wallFormats = new Map<string, Intl.DateTimeFormat>();
function wallTime(date: Date, timeZone: string): Wall {
  let fmt = wallFormats.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      hourCycle: "h23",
    });
    wallFormats.set(timeZone, fmt);
  }
  const p: Record<string, number> = {};
  for (const part of fmt.formatToParts(date)) if (part.type !== "literal") p[part.type] = Number(part.value);
  return { y: p.year, m: p.month, d: p.day, hour: p.hour % 24, minute: p.minute };
}

/** Jour de la semaine, 0 = dimanche, d'une date calendaire. */
const weekdayOf = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();

function isWorkingDay(y: number, m: number, d: number): boolean {
  const wd = weekdayOf(y, m, d);
  return wd !== 0 && wd !== 6 && !isFrenchPublicHoliday(y, m, d);
}

export function isSendingWindow(now: Date = new Date()): boolean {
  const w = wallTime(now, "Europe/Paris");
  return isWorkingDay(w.y, w.m, w.d) && w.hour >= WINDOW_START_HOUR && w.hour < WINDOW_END_HOUR;
}

/** Instant (UTC) où il est `hour`h00 à Paris le jour calendaire donné (gère l'heure d'été). */
function parisInstant(y: number, m: number, d: number, hour: number): Date {
  let guess = Date.UTC(y, m - 1, d, hour);
  for (let i = 0; i < 2; i++) {
    const w = wallTime(new Date(guess), "Europe/Paris");
    const shown = Date.UTC(w.y, w.m - 1, w.d, w.hour, w.minute);
    guess += Date.UTC(y, m - 1, d, hour) - shown;
  }
  return new Date(guess);
}

/**
 * Prochain début de fenêtre (9h00 Paris d'un jour ouvré non férié), strictement après `now`.
 * Si `now` est déjà dans la fenêtre, renvoie `now` lui-même.
 */
export function nextSendingWindow(now: Date = new Date()): Date {
  if (isSendingWindow(now)) return now;
  const today = wallTime(now, "Europe/Paris");
  for (let offset = 0; offset < 30; offset++) {
    const day = new Date(Date.UTC(today.y, today.m - 1, today.d + offset));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    if (!isWorkingDay(y, m, d)) continue;
    const start = parisInstant(y, m, d, WINDOW_START_HOUR);
    if (start.getTime() > now.getTime()) return start;
  }
  // Inatteignable (< 30 jours consécutifs sans jour ouvré) ; repli défensif.
  return parisInstant(today.y, today.m, today.d + 1, WINDOW_START_HOUR);
}

const DAY_FR = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const hhmm = (w: Wall) => `${w.hour}h${String(w.minute).padStart(2, "0")}`;

/** « Envoi possible lundi à 9h00 (Paris), soit 17h00 à Tokyo ». */
export function formatNextWindow(next: Date, now: Date = new Date()): string {
  const paris = wallTime(next, "Europe/Paris");
  const local = wallTime(next, "Asia/Tokyo");
  const today = wallTime(now, "Europe/Paris");
  const diff = Math.round((Date.UTC(paris.y, paris.m - 1, paris.d) - Date.UTC(today.y, today.m - 1, today.d)) / 86_400_000);
  const day = diff === 0 ? "aujourd'hui" : diff === 1 ? "demain" : DAY_FR[weekdayOf(paris.y, paris.m, paris.d)];
  return `Envoi possible ${day} à ${hhmm(paris)} (Paris), soit ${hhmm(local)} à Tokyo`;
}

/** Libellé prêt à afficher quand on est hors fenêtre, sinon null. */
export function nextWindowLabel(now: Date = new Date()): string | null {
  return isSendingWindow(now) ? null : formatNextWindow(nextSendingWindow(now), now);
}
