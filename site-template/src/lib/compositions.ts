/**
 * Logique pure des compositions de page « salon » (coiffeurs) : nom sur deux lignes, picto d'une
 * prestation, prestation qui reçoit le nuancier, choix de la citation, lignes d'horaires.
 * Module PUR (aucun import à l'exécution) : testable avec `node --test`.
 */

import type { OpeningStatus, Slot } from "./opening-hours.ts";

export const COMPOSITIONS = ["salon-nuancier", "salon-quartier", "boulangerie-ardoise", "boulangerie-mie"] as const;
export type Composition = (typeof COMPOSITIONS)[number];

/** Gamme fixe de tons de cheveux de la composition « Nuancier » (indépendante de l'accent). */
export const NUANCIER = ["#2E1518", "#632931", "#8E4637", "#B97A57", "#DDB48E"] as const;

/** Minuscules, sans accents ni ligatures. */
export function plain(text: string): string {
  return text
    .toLowerCase()
    .replace(/œ/g, "oe")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

/** Nom sur deux lignes : le dernier mot en accent s'il y en a au moins deux, sinon une ligne. */
export function splitName(name: string): { top: string; accent: string | null } {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return { top: words[0] ?? name.trim(), accent: null };
  return { top: words.slice(0, -1).join(" "), accent: words[words.length - 1] };
}

/** Échelle de la taille du nom : 1 jusqu'à 8 caractères pour le mot le plus long, puis réduite (min 0,35). */
export function nameScale(split: { top: string; accent: string | null }): number {
  const longest = Math.max(
    ...split.top.split(/\s+/).map((word) => word.length),
    split.accent?.length ?? 0,
  );
  if (longest <= 8) return 1;
  return Math.round(Math.max(0.35, 8 / longest) * 100) / 100;
}

export type ServiceIcon = "chignon" | "brush" | "scissors" | "comb";

/** Picto d'une prestation, par mots-clés du nom. Chignon avant couleur avant coupe ; défaut : peigne. */
export function pickServiceIcon(name: string): ServiceIcon {
  const text = plain(name);
  if (/chignon|mariage|ceremonie|attache/.test(text)) return "chignon";
  if (/couleur|coloration|balayage|meche|ombre/.test(text)) return "brush";
  if (/coupe|coiffage|brushing/.test(text)) return "scissors";
  return "comb";
}

const COLOR_WORDS = /\b(couleurs?|colorations?|balayages?|meches?|ombres?)\b/;

/** Index de la PREMIÈRE prestation de couleur (reçoit la mini-gamme du nuancier), ou -1. */
export function nuancierIndex(items: readonly { name: string }[]): number {
  return items.findIndex((item) => COLOR_WORDS.test(plain(item.name)));
}

/** Grande citation : l'avis le plus court d'au plus `max` caractères, texte intact ; sinon null. */
export function pickFeaturedQuote<T extends { text: string }>(reviews: readonly T[], max = 180): T | null {
  let best: T | null = null;
  for (const review of reviews) {
    if (review.text.length > max) continue;
    if (best === null || review.text.length < best.text.length) best = review;
  }
  return best;
}

/** Avis le plus court, quelle que soit sa longueur (jamais tronqué). */
export function shortestReview<T extends { text: string }>(reviews: readonly T[]): T | null {
  let best: T | null = null;
  for (const review of reviews) if (best === null || review.text.length < best.text.length) best = review;
  return best;
}

/** « 4,4 » : une décimale au plus, virgule française. */
export function ratingFr(rating: number): string {
  return (Math.round(rating * 10) / 10).toString().replace(".", ",");
}

const NBSP = " ";

function clock(minutes: number, long: boolean): string {
  const inDay = minutes % 1440;
  const h = Math.floor(inDay / 60);
  const m = inDay % 60;
  if (long) return m === 0 ? `${h}${NBSP}h` : `${h}${NBSP}h${NBSP}${String(m).padStart(2, "0")}`;
  return m === 0 ? `${h}` : `${h}h${String(m).padStart(2, "0")}`;
}

export type HoursRow = {
  /** « Lundi » */
  day: string;
  /** « L » */
  initial: string;
  closed: boolean;
  /** « 9 h – 12 h, 14 h – 19 h » ou « Fermé » */
  long: string;
  /** Un élément par créneau : « 9–19 », « 8h30–18 » (vide si fermé). */
  short: string[];
};

const DAYS = ["Lundi", "Mardi", "Mercredi", "Jeudi", "Vendredi", "Samedi", "Dimanche"] as const;
const INITIALS = ["L", "M", "M", "J", "V", "S", "D"] as const;

/** Les 7 jours (lundi d'abord) à partir de la semaine analysée par `parseHours`. */
export function hoursRows(week: readonly (readonly Slot[])[]): HoursRow[] {
  return DAYS.map((day, index) => {
    const slots = week[index] ?? [];
    return {
      day,
      initial: INITIALS[index],
      closed: slots.length === 0,
      long: slots.length === 0 ? "Fermé" : slots.map((s) => `${clock(s.start, true)} – ${clock(s.end, true)}`).join(", "),
      short: slots.map((s) => `${clock(s.start, false)}–${clock(s.end, false)}`),
    };
  });
}

/** « 19h30 » → « 19 h 30 », « 9h00 » → « 9 h » (le reste du texte est conservé). */
function spaceTimes(text: string): string {
  return text.replace(/(\d{1,2})h(\d{2})/g, (_, h: string, m: string) =>
    m === "00" ? `${Number(h)}${NBSP}h` : `${Number(h)}${NBSP}h${NBSP}${m}`,
  );
}

/** Découpe l'état d'ouverture (libellé de `openingStatus`) en une partie forte et un détail. */
export function statusParts(status: OpeningStatus): { strong: string; rest: string } {
  const [head, tail = ""] = status.label.split(" · ");
  if (status.state === "open") {
    return { strong: "Ouvert maintenant", rest: `jusqu'à ${spaceTimes(tail.replace(/^Ferme à /, ""))}` };
  }
  if (status.state === "closing-soon") {
    return { strong: head, rest: `à ${spaceTimes(tail)}` };
  }
  return { strong: head, rest: spaceTimes(tail) };
}

function channels(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

/** Mélange : `ratio` de `a`, le reste de `b` (#RRGGBB). */
export function mixHex(a: string, b: string, ratio: number): string {
  const ca = channels(a);
  const cb = channels(b);
  const mixed = ca.map((c, i) => Math.round(c * ratio + cb[i] * (1 - ratio)));
  return `#${mixed.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** Teinte claire dérivée de l'accent : 10 % d'accent, 90 % de blanc. */
export function blushOf(accent: string): string {
  return mixHex(accent, "#ffffff", 0.1);
}

export type HoursSentence = {
  /** « Du mardi au samedi », « Le samedi », « Tous les jours » */
  lead: string;
  /** « 8 h – 19 h 30 » ou « 9 h – 12 h et 14 h – 19 h » */
  hours: string;
  /** « Fermé le dimanche et le lundi. » ou null (ouvert tous les jours) */
  closed: string | null;
  /** Phrase complète : « Du mardi au samedi, 8 h – 19 h 30 » */
  text: string;
};

const DAYS_LOWER = ["lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi", "dimanche"] as const;

function listFr(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} et ${items[items.length - 1]}`;
}

/**
 * Horaires en une phrase : mêmes créneaux sur une suite de jours consécutifs (lundi → dimanche, sans
 * passer d'une semaine à l'autre), fermé les autres jours. Tout cas irrégulier (créneaux différents,
 * jours ouverts séparés, aucun jour ouvert) renvoie null : l'appelant affiche alors les jours un par un.
 */
export function hoursSentence(week: readonly (readonly Slot[])[]): HoursSentence | null {
  if (week.length !== 7) return null;
  const open = week.flatMap((slots, day) => (slots.length > 0 ? [day] : []));
  if (open.length === 0) return null;
  const first = open[0];
  const last = open[open.length - 1];
  if (last - first + 1 !== open.length) return null;
  const key = (slots: readonly Slot[]) => slots.map((s) => `${s.start}-${s.end}`).join(",");
  const reference = key(week[first]);
  if (open.some((day) => key(week[day]) !== reference)) return null;

  const hours = listFr(week[first].map((s) => `${clock(s.start, true)} – ${clock(s.end, true)}`));
  let lead: string;
  if (open.length === 7) lead = "Tous les jours";
  else if (open.length === 1) lead = `Le ${DAYS_LOWER[first]}`;
  else if (open.length === 2) lead = `Le ${DAYS_LOWER[first]} et le ${DAYS_LOWER[last]}`;
  else lead = `Du ${DAYS_LOWER[first]} au ${DAYS_LOWER[last]}`;

  // Jours fermés, dans l'ordre qui suit la dernière journée ouverte (« dimanche et lundi »).
  const closedDays: string[] = [];
  for (let step = 1; step <= 7 - open.length; step += 1) {
    closedDays.push(`le ${DAYS_LOWER[(last + step) % 7]}`);
  }
  const closed = closedDays.length === 0 ? null : `Fermé ${listFr(closedDays)}.`;
  return { lead, hours, closed, text: `${lead}, ${hours}` };
}
