/**
 * Performance des SMS de premier contact et santé des sites (étape 68). Module PUR, lecture seule :
 * aucun I/O, `now` en paramètre, jours et heures de Paris.
 */

import { OPT_OUT_RE } from "./opt-out.ts";
import { preflightAlerts } from "./preflight.ts";
import { parisDayOf } from "./radar.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
export const REPLY_WINDOW_DAYS = 14;
export const MIN_DECIDED = 10;
export const UNKNOWN = "(inconnue)";

export type Period = "30d" | "90d" | "all";

// ---------- Jours et heures de Paris ----------

/** Ajoute `n` jours à un jour calendaire AAAA-MM-JJ. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Nombre de jours calendaires entre deux jours AAAA-MM-JJ (b - a). */
export function daysBetween(a: string, b: string): number {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / DAY_MS);
}

const PARIS_HOUR = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Paris", hour: "numeric", hourCycle: "h23" });
const parisHourOf = (d: Date): number => Number(PARIS_HOUR.format(d)) % 24;

export function slotOf(d: Date): string {
  const h = parisHourOf(d);
  if (h >= 9 && h < 12) return "9h-12h";
  if (h >= 12 && h < 14) return "12h-14h";
  if (h >= 14 && h < 17) return "14h-17h";
  if (h >= 17 && h < 19) return "17h-19h";
  return "hors créneau";
}

// ---------- Envois ----------

/** Ville : espaces normalisés, première lettre de chaque mot en capitale (« lyon », « LYON » → « Lyon »). */
function cityLabel(v: string | null | undefined): string {
  const t = (v ?? "").trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
  if (!t) return UNKNOWN;
  return t.replace(/(^|[\s-])(\p{L})/gu, (_m, sep: string, c: string) => sep + c.toLocaleUpperCase("fr"));
}

export type TaskRow = { businessId: string; angle: string | null; channel: string | null };
export type MessageRow = { businessId: string; direction: "OUTBOUND" | "INBOUND"; channel: string | null; content: string; createdAt: string };
export type TrialRow = { businessId: string; changedAt: string };
export type BusinessInfo = { id: string; niche: string | null; city: string | null };

export type Send = {
  businessId: string;
  sentAt: string;
  angle: string;
  niche: string;
  city: string;
  replied: boolean;
  stopped: boolean;
  trial: boolean;
  pending: boolean;
  replyHours: number | null;
};

const clean = (v: string | null | undefined, lower = false): string => {
  const t = (v ?? "").trim();
  if (!t) return UNKNOWN;
  return lower ? t.toLowerCase() : t;
};

/** Un envoi = tâche SEND_MESSAGE exécutée + premier message OUTBOUND SMS du commerce (sinon ignoré). */
export function buildSends(
  input: { tasks: TaskRow[]; messages: MessageRow[]; trials: TrialRow[]; businesses: BusinessInfo[] },
  now: Date,
): Send[] {
  const info = new Map(input.businesses.map((b) => [b.id, b]));
  const angles = new Map<string, string | null>();
  for (const t of input.tasks) {
    if (t.channel !== null && t.channel !== "SMS") continue; // seuls les premiers contacts par SMS
    if (!angles.has(t.businessId) || t.angle) angles.set(t.businessId, t.angle);
  }
  const firstSms = new Map<string, number>();
  const inbound = new Map<string, { at: number; content: string }[]>();
  for (const m of input.messages) {
    const at = Date.parse(m.createdAt);
    if (Number.isNaN(at)) continue;
    if (m.direction === "OUTBOUND" && m.channel === "SMS") {
      const cur = firstSms.get(m.businessId);
      if (cur === undefined || at < cur) firstSms.set(m.businessId, at);
    } else if (m.direction === "INBOUND") {
      const list = inbound.get(m.businessId) ?? [];
      list.push({ at, content: m.content });
      inbound.set(m.businessId, list);
    }
  }
  const trials = new Map<string, number[]>();
  for (const t of input.trials) {
    const at = Date.parse(t.changedAt);
    if (Number.isNaN(at)) continue;
    trials.set(t.businessId, [...(trials.get(t.businessId) ?? []), at]);
  }

  const out: Send[] = [];
  for (const [businessId, angle] of angles) {
    const sentMs = firstSms.get(businessId);
    if (sentMs === undefined) continue;
    const end = sentMs + REPLY_WINDOW_DAYS * DAY_MS;
    const inWindow = (inbound.get(businessId) ?? []).filter((m) => m.at > sentMs && m.at <= end).sort((a, b) => a.at - b.at);
    const stopped = inWindow.some((m) => OPT_OUT_RE.test(m.content));
    const firstReply = inWindow.find((m) => !OPT_OUT_RE.test(m.content));
    const replied = firstReply !== undefined;
    const b = info.get(businessId);
    out.push({
      businessId,
      sentAt: new Date(sentMs).toISOString(),
      angle: clean(angle),
      niche: clean(b?.niche, true),
      city: cityLabel(b?.city),
      replied,
      stopped,
      trial: (trials.get(businessId) ?? []).some((t) => t > sentMs),
      pending: end > now.getTime() && !replied && !stopped,
      replyHours: firstReply ? (firstReply.at - sentMs) / HOUR_MS : null,
    });
  }
  return out.sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.businessId.localeCompare(b.businessId));
}

// ---------- Agrégats ----------

export type StatRow = {
  key: string;
  sent: number;
  pending: number;
  decided: number;
  replied: number;
  stopped: number;
  trials: number;
  replyRate: number | null;
  stopRate: number | null;
  trialRate: number | null;
  medianReplyHours: number | null;
  enough: boolean;
};

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function row(key: string, sends: Send[]): StatRow {
  const sent = sends.length;
  const pending = sends.filter((s) => s.pending).length;
  const decided = sent - pending;
  const replied = sends.filter((s) => s.replied).length;
  const stopped = sends.filter((s) => s.stopped).length;
  const trials = sends.filter((s) => s.trial).length;
  return {
    key,
    sent,
    pending,
    decided,
    replied,
    stopped,
    trials,
    replyRate: decided > 0 ? replied / decided : null,
    stopRate: decided > 0 ? stopped / decided : null,
    trialRate: sent > 0 ? trials / sent : null,
    medianReplyHours: median(sends.flatMap((s) => (s.replyHours === null ? [] : [s.replyHours]))),
    enough: decided >= MIN_DECIDED,
  };
}

function group(sends: Send[], keyOf: (s: Send) => string): StatRow[] {
  const map = new Map<string, Send[]>();
  for (const s of sends) {
    const k = keyOf(s);
    map.set(k, [...(map.get(k) ?? []), s]);
  }
  return [...map].map(([k, list]) => row(k, list)).sort((a, b) => b.sent - a.sent || a.key.localeCompare(b.key, "fr"));
}

export type Summary = { total: StatRow; byAngle: StatRow[]; byNiche: StatRow[]; byCity: StatRow[]; bySlot: StatRow[] };

export function summarize(sends: Send[], now: Date, period: Period): Summary {
  const days = period === "30d" ? 30 : period === "90d" ? 90 : null;
  const since = days === null ? null : addDays(parisDayOf(now), -(days - 1));
  const kept = since === null ? sends : sends.filter((s) => parisDayOf(new Date(s.sentAt)) >= since);
  return {
    total: row("total", kept),
    byAngle: group(kept, (s) => s.angle),
    byNiche: group(kept, (s) => s.niche),
    byCity: group(kept, (s) => s.city),
    bySlot: group(kept, (s) => slotOf(new Date(s.sentAt))),
  };
}

// ---------- Santé des sites ----------

export type HealthBusiness = {
  id: string;
  slug: string | null;
  name: string;
  status: string;
  statusChangedAt: string | null;
  siteConfig: unknown;
};
export type VisitDay = { businessId: string; day: string; visits: number };
export type ClickDay = { businessId: string; day: string; clicks: number };
export type HealthLevel = "critique" | "à vérifier" | "risque";
export type HealthIssue = { businessId: string; name: string; slug: string | null; level: HealthLevel; text: string };
export type Health = { issues: HealthIssue[]; healthyCount: number; checked: number };

export const HEALTH_STATUSES = ["READY_TO_SEND", "TRIAL", "ACTIVE", "PAST_DUE"] as const;
const LEVEL_RANK: Record<HealthLevel, number> = { critique: 0, "à vérifier": 1, risque: 2 };

export function siteHealth(businesses: HealthBusiness[], visits: VisitDay[], clicks: ClickDay[], now: Date): Health {
  const today = parisDayOf(now);
  const visitFrom = addDays(today, -2);
  const clickFrom = addDays(today, -29);
  const visited = new Set(visits.filter((v) => v.visits > 0 && v.day >= visitFrom && v.day <= today).map((v) => v.businessId));
  const clicked = new Set(clicks.filter((c) => c.clicks > 0 && c.day >= clickFrom && c.day <= today).map((c) => c.businessId));

  const issues: HealthIssue[] = [];
  const scope = businesses.filter((b) => (HEALTH_STATUSES as readonly string[]).includes(b.status));
  let healthy = 0;
  for (const b of scope) {
    const found: { level: HealthLevel; text: string }[] = [];
    const alerts = preflightAlerts(b.siteConfig);
    if (alerts.includes("Site introuvable")) {
      found.push({ level: "critique", text: "Site introuvable : configuration invalide" });
    } else {
      for (const a of alerts) found.push({ level: "à vérifier", text: a });
    }
    const since = b.statusChangedAt ? parisDayOf(new Date(b.statusChangedAt)) : null;
    const age = since && !Number.isNaN(Date.parse(b.statusChangedAt ?? "")) ? daysBetween(since, today) : null;
    if (b.status === "TRIAL" && age !== null && age >= 3 && !visited.has(b.id)) {
      found.push({ level: "à vérifier", text: "Essai depuis 3 jours ou plus sans aucune visite sur les 3 derniers jours" });
    }
    if ((b.status === "ACTIVE" || b.status === "PAST_DUE") && age !== null && age >= 30 && !clicked.has(b.id)) {
      found.push({ level: "risque", text: "Client depuis 30 jours ou plus sans aucun clic sur les 30 derniers jours" });
    }
    if (found.length === 0) healthy += 1;
    for (const f of found) issues.push({ businessId: b.id, name: b.name, slug: b.slug, ...f });
  }
  issues.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || a.name.localeCompare(b.name, "fr") || a.text.localeCompare(b.text, "fr"));
  return { issues, healthyCount: healthy, checked: scope.length };
}
