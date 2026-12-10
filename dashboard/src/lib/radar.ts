/**
 * Radar des prospects chauds (page « Aujourd'hui »). Module PUR (seul import : dnc.ts, pur), testable avec `node --test`.
 * Tous les calculs prennent `now` en paramètre ; la journée est celle de Paris.
 */

import { dncKeys, type DncDigestTable, type DncKind } from "./dnc.ts";

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

/** Visite ouverte au moins 10 min après l'envoi : écarte le test du lien par le fondateur juste après l'envoi. */
export const MIN_DELAY_AFTER_SEND_MS = 10 * MIN_MS;
const BURNING_MS = 2 * HOUR_MS;
const HOT_MS = 24 * HOUR_MS;
const WARM_MS = 72 * HOUR_MS;
const SILENT_MS = 3 * DAY_MS;

export type RadarHeat = "BRULANT" | "CHAUD" | "TIEDE" | "SILENCIEUX" | "ACTIF";
export type RadarKind = "PROSPECT" | "TRIAL";
export type RadarClickKind = "CALL" | "DIRECTIONS" | "BOOKING" | "CONTACT";

/** Ligne d'agrégat site_visits (un commerce, un jour de Paris). */
export type RadarVisitDay = { day: string; visits: number; lastAt: string };
/** Ligne d'agrégat site_clicks (un commerce, un jour de Paris, un type). */
export type RadarClickDay = { day: string; kind: string; clicks: number };

export type RadarBusiness = {
  businessId: string;
  name: string;
  niche: string | null;
  city: string | null;
  /** Numéro déjà normalisé en E.164 (ou null). */
  phone: string | null;
  status: string;
  statusChangedAt: string | null;
  visits: RadarVisitDay[];
  clicks: RadarClickDay[];
  /** Date ISO du premier SMS envoyé. */
  firstSent: string | null;
  /** Direction du dernier message du fil. */
  lastMessageDirection: "INBOUND" | "OUTBOUND" | null;
  optedOut: boolean;
  /** Dernier contact/appel du journal CRM (ISO). */
  lastContact: string | null;
};

export type RadarItem = {
  kind: RadarKind;
  businessId: string;
  name: string;
  niche: string | null;
  city: string | null;
  phone: string | null;
  heat: RadarHeat;
  /** ISO de la dernière visite ; null pour un essai jamais visité. */
  lastAt: string | null;
  visits: number;
  visitDays: number;
  detail: string;
  /** Essai uniquement : jours restants (≤ 0 : terminé). */
  daysLeft?: number;
  /** Essai uniquement : clics d'intention depuis le début de l'essai. */
  clicks?: Record<RadarClickKind, number>;
};

/** Ligne d'opposition (do_not_contact, reason OPT_OUT) : chaque colonne contient une empreinte (64 hexadécimaux), jamais la valeur (migration 020). */
export type OptOutRow = { siren?: string | null; siret?: string | null; place_id?: string | null; phone?: string | null };

/**
 * Vrai si le commerce est en opposition : SIREN entier (siret[:9]), SIRET, fiche Google ou téléphone (9 derniers chiffres).
 * Compare des empreintes. `digests` = empreintes des clés des candidats (dnc-server). Échec fermé : une clé valide du
 * candidat absente de `digests` compte comme bloquée, jamais comme libre.
 */
export function optOutMatcher(
  rows: OptOutRow[],
  digests: DncDigestTable,
): (b: { phone: string | null; siret: string | null; placeId: string | null }) => boolean {
  const sirens = new Set(rows.flatMap((r) => (r.siren ? [r.siren] : [])));
  const sirets = new Set(rows.flatMap((r) => (r.siret ? [r.siret] : [])));
  const places = new Set(rows.flatMap((r) => (r.place_id ? [r.place_id] : [])));
  const phones = new Set(rows.flatMap((r) => (r.phone ? [r.phone] : [])));
  // Vrai si la clé existe et que son empreinte est inconnue (bloqué) ou présente dans la liste.
  const hit = (kind: DncKind, key: string | null, list: Set<string>): boolean => {
    if (key === null) return false;
    const d = digests[kind].get(key);
    return d === undefined || list.has(d);
  };
  return (b) => {
    const k = dncKeys(b);
    return hit("phone", k.phone, phones) || hit("siret", k.siret, sirets) || hit("siren", k.siren, sirens) || hit("place_id", k.place_id, places);
  };
}

export const HEAT_RANK: Record<RadarHeat, number> = { BRULANT: 0, CHAUD: 1, SILENCIEUX: 2, TIEDE: 3, ACTIF: 4 };

const PARIS_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" });
export const parisDayOf = (d: Date): string => PARIS_DAY.format(d);

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
const ms = (iso: string) => Date.parse(iso);

function prospectItem(b: RadarBusiness, now: Date): RadarItem | null {
  if (b.status !== "READY_TO_SEND" || !b.firstSent || b.optedOut) return null;
  if (b.lastMessageDirection === "INBOUND") return null; // déjà dans « Réponses »
  const sentAt = ms(b.firstSent);
  const minAt = sentAt + MIN_DELAY_AFTER_SEND_MS;
  const sentDay = parisDayOf(new Date(sentAt));
  // Ne garde que les jours de visite dont la dernière visite est ≥ 10 min après l'envoi.
  const rows = b.visits.filter((v) => v.day >= sentDay && ms(v.lastAt) >= minAt);
  if (rows.length === 0) return null;
  const lastAt = rows.reduce((m, v) => (ms(v.lastAt) > ms(m) ? v.lastAt : m), rows[0].lastAt);
  if (b.lastContact && ms(b.lastContact) > ms(lastAt)) return null; // appelé / recontacté depuis la dernière visite
  const age = now.getTime() - ms(lastAt);
  if (age >= WARM_MS) return null;
  const visitDays = new Set(rows.map((v) => v.day)).size;
  // Le jour de l'envoi, l'agrégat quotidien mélange les essais du fondateur (avant l'envoi) et le commerçant : on n'y compte qu'une visite.
  const visits = rows.reduce((n, v) => n + (v.day === sentDay ? Math.min(v.visits, 1) : v.visits), 0);
  const heat: RadarHeat = age < BURNING_MS || (visitDays >= 2 && age < WARM_MS) ? "BRULANT" : age < HOT_MS ? "CHAUD" : "TIEDE";
  const detail = `${plural(visits, "visite", "visites")}${visitDays > 1 ? ` sur ${visitDays} jours` : ""}`;
  return { kind: "PROSPECT", businessId: b.businessId, name: b.name, niche: b.niche, city: b.city, phone: b.phone, heat, lastAt, visits, visitDays, detail };
}

function trialItem(b: RadarBusiness, now: Date, trialDays: number): RadarItem | null {
  if (b.status !== "TRIAL" || b.optedOut || !b.statusChangedAt) return null;
  const start = ms(b.statusChangedAt);
  const startDay = parisDayOf(new Date(start));
  const daysLeft = Math.ceil((start + trialDays * DAY_MS - now.getTime()) / DAY_MS);
  if (daysLeft <= 0) return null; // essai terminé : déjà dans l'action « Essai terminé »
  const rows = b.visits.filter((v) => v.day >= startDay);
  const visits = rows.reduce((n, v) => n + v.visits, 0);
  const visitDays = new Set(rows.map((v) => v.day)).size;
  const lastAt = rows.length > 0 ? rows.reduce((m, v) => (ms(v.lastAt) > ms(m) ? v.lastAt : m), rows[0].lastAt) : null;
  const clicks: Record<RadarClickKind, number> = { CALL: 0, DIRECTIONS: 0, BOOKING: 0, CONTACT: 0 };
  for (const c of b.clicks) if (c.day >= startDay && c.kind in clicks) clicks[c.kind as RadarClickKind] += c.clicks;
  const silent = lastAt === null || now.getTime() - ms(lastAt) >= SILENT_MS;
  // Essai silencieux déjà rappelé (journal CRM) dans les 3 derniers jours, sans visite depuis : il sort du radar le temps de laisser agir l'appel.
  if (silent && b.lastContact && now.getTime() - ms(b.lastContact) < SILENT_MS && (lastAt === null || ms(b.lastContact) > ms(lastAt))) return null;
  const parts = [
    `Essai : J-${daysLeft}`,
    plural(visits, "visite", "visites"),
  ];
  const cl: string[] = [];
  if (clicks.CALL) cl.push(plural(clicks.CALL, "appel", "appels"));
  if (clicks.DIRECTIONS) cl.push(plural(clicks.DIRECTIONS, "itinéraire", "itinéraires"));
  if (clicks.BOOKING) cl.push(plural(clicks.BOOKING, "réservation", "réservations"));
  if (clicks.CONTACT) cl.push(plural(clicks.CONTACT, "contact", "contacts"));
  if (cl.length > 0) parts.push(cl.join(", "));
  return {
    kind: "TRIAL",
    businessId: b.businessId,
    name: b.name,
    niche: b.niche,
    city: b.city,
    phone: b.phone,
    heat: silent ? "SILENCIEUX" : "ACTIF",
    lastAt,
    visits,
    visitDays,
    detail: parts.join(" · "),
    daysLeft,
    clicks,
  };
}

/** Radar trié : température (BRULANT > CHAUD > SILENCIEUX > TIEDE > ACTIF), puis dernière visite la plus récente. */
export function buildRadar(businesses: RadarBusiness[], now: Date, trialDays: number): RadarItem[] {
  const items: RadarItem[] = [];
  for (const b of businesses) {
    if (b.status === "DISCARDED" || b.status === "CHURNED") continue;
    const it = prospectItem(b, now) ?? trialItem(b, now, trialDays);
    if (it) items.push(it);
  }
  const t = (i: RadarItem) => (i.lastAt ? ms(i.lastAt) : 0);
  return items.sort((a, b) => HEAT_RANK[a.heat] - HEAT_RANK[b.heat] || t(b) - t(a));
}
