/**
 * Horaires d'ouverture : lecture des lignes texte produites par le backend
 * (`format_opening_hours`) et calcul de l'état « ouvert / fermé ».
 * Module PUR, sans import : testable avec `node --test`.
 * Miroir de site-template/src/lib/opening-hours.ts (copie identique ; seule `parseHours` est utilisée ici).
 */

/** Créneau en minutes depuis minuit ; `end` > 1440 = se prolonge le lendemain. */
export type Slot = { start: number; end: number };

export type ParsedHours = { ok: true; week: Slot[][] } | { ok: false; badLine: string };

export type OpeningState = "open" | "closing-soon" | "closed";
export type OpeningStatus = { state: OpeningState; label: string };

export type ParisNow = { weekday: number; minutes: number; y: number; m: number; d: number };

const DAY_NAMES = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"] as const;
const DAY_LABELS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"] as const;
const DAY_INDEX: Record<string, number> = {};
DAY_NAMES.forEach((name, index) => {
  DAY_INDEX[name] = index;
  DAY_INDEX[name.slice(0, 3)] = index;
});

const DAY_MINUTES = 1440;
const CLOSING_SOON_MINUTES = 30;
const DASH = "[\\u2013\\u2014\\u2012-]";

function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

function dayIndex(token: string): number | null {
  const key = normalize(token).replace(/\.$/, "");
  return key in DAY_INDEX ? DAY_INDEX[key] : null;
}

/** « Mer–Ven », « Dim–Lun » (boucle), « Mardi » → jours concernés, ou null. */
function parseDays(label: string): number[] | null {
  const parts = label.split(new RegExp(`\\s*${DASH}\\s*`));
  if (parts.length === 1) {
    const day = dayIndex(parts[0]);
    return day === null ? null : [day];
  }
  if (parts.length !== 2) return null;
  const from = dayIndex(parts[0]);
  const to = dayIndex(parts[1]);
  if (from === null || to === null) return null;
  const days: number[] = [];
  for (let day = from; ; day = (day + 1) % 7) {
    days.push(day);
    if (day === to) break;
  }
  return days;
}

function parseTime(text: string): number | null {
  const match = /^(\d{1,2})\s*[h:]\s*(\d{2})?$/i.exec(text.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = match[2] === undefined ? 0 : Number(match[2]);
  if (hours > 24 || minutes > 59 || (hours === 24 && minutes > 0)) return null;
  return hours * 60 + minutes;
}

function parseSlots(text: string): Slot[] | null {
  const slots: Slot[] = [];
  for (const chunk of text.split(/\s*,\s*/)) {
    const bounds = chunk.split(new RegExp(`\\s*${DASH}\\s*`));
    if (bounds.length !== 2) return null;
    const start = parseTime(bounds[0]);
    const end = parseTime(bounds[1]);
    if (start === null || end === null) return null;
    slots.push({ start, end: end <= start ? end + DAY_MINUTES : end });
  }
  return slots;
}

export function parseHours(lines: string[]): ParsedHours {
  const week: (Slot[] | null)[] = Array.from({ length: 7 }, () => null);
  for (const line of lines) {
    const match = /^\s*([^:]+?)\s*:\s*(.+?)\s*$/.exec(line);
    if (!match) return { ok: false, badLine: line };
    const days = parseDays(match[1]);
    if (!days) return { ok: false, badLine: line };
    const rest = normalize(match[2]);
    const slots = rest === "ferme" ? [] : parseSlots(match[2]);
    if (!slots) return { ok: false, badLine: line };
    for (const day of days) {
      if (week[day] !== null) return { ok: false, badLine: line };
      week[day] = slots.map((slot) => ({ ...slot })).sort((a, b) => a.start - b.start);
    }
  }
  const missing = week.flatMap((slots, day) => (slots === null ? [DAY_LABELS[day]] : []));
  if (missing.length > 0) return { ok: false, badLine: `jour manquant : ${missing.join(", ")}` };
  return { ok: true, week: week as Slot[][] };
}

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

function formatTime(minutes: number): string {
  const inDay = minutes % DAY_MINUTES;
  return `${Math.floor(inDay / 60)}h${String(inDay % 60).padStart(2, "0")}`;
}

/** État à l'instant donné ; null si jour férié ou aucun créneau dans la semaine. */
export function openingStatus(week: Slot[][], now: ParisNow): OpeningStatus | null {
  if (isFrenchPublicHoliday(now.y, now.m, now.d)) return null;
  if (!week.some((slots) => slots.length > 0)) return null;

  // Créneaux en minutes depuis minuit d'aujourd'hui, de la veille (déborde sur aujourd'hui) à J+8.
  const intervals: (Slot & { from: number })[] = [];
  const holiday = (offset: number) => {
    const date = new Date(Date.UTC(now.y, now.m - 1, now.d + offset));
    return isFrenchPublicHoliday(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
  };
  for (let offset = -1; offset <= 8; offset++) {
    for (const slot of week[(((now.weekday + offset) % 7) + 7) % 7]) {
      intervals.push({ start: slot.start + offset * DAY_MINUTES, end: slot.end + offset * DAY_MINUTES, from: offset });
    }
  }
  intervals.sort((a, b) => a.start - b.start);
  const merged: (Slot & { from: number })[] = [];
  for (const slot of intervals) {
    const last = merged[merged.length - 1];
    if (last && slot.start <= last.end) last.end = Math.max(last.end, slot.end);
    else merged.push({ ...slot });
  }

  const current = merged.find((slot) => slot.start <= now.minutes && now.minutes < slot.end);
  // Créneau commencé un jour férié (la veille, passé minuit) : horaires incertains.
  if (current && current.from < 0 && holiday(current.from)) return null;
  if (current) {
    return current.end - now.minutes <= CLOSING_SOON_MINUTES
      ? { state: "closing-soon", label: `Ferme bientôt · ${formatTime(current.end)}` }
      : { state: "open", label: `Ouvert · Ferme à ${formatTime(current.end)}` };
  }
  const next = merged.find((slot) => slot.start > now.minutes);
  if (!next) return null;
  const offset = Math.floor(next.start / DAY_MINUTES);
  // Un jour férié avant la réouverture annoncée : on ne sait pas si le commerce ouvre ce jour-là.
  for (let day = 1; day <= offset; day++) if (holiday(day)) return null;
  const at = formatTime(next.start);
  if (offset <= 0) return { state: "closed", label: `Fermé · Ouvre à ${at}` };
  if (offset === 1) return { state: "closed", label: `Fermé · Ouvre demain à ${at}` };
  const day = DAY_NAMES[(now.weekday + offset) % 7];
  return { state: "closed", label: `Fermé · Ouvre ${day} à ${at}` };
}

const parisParts = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Paris",
  weekday: "short",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "numeric",
  hourCycle: "h23",
});
const WEEKDAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function parisNow(date: Date): ParisNow {
  const parts: Record<string, string> = {};
  for (const part of parisParts.formatToParts(date)) parts[part.type] = part.value;
  return {
    weekday: WEEKDAY_SHORT.indexOf(parts.weekday),
    minutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute),
    y: Number(parts.year),
    m: Number(parts.month),
    d: Number(parts.day),
  };
}
