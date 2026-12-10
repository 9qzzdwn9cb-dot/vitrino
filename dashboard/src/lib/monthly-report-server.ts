import "server-only";

import { env } from "@/lib/env";
import {
  buildMonthlyReport,
  EMPTY_COUNTS,
  monthName,
  onlineAllOfMonth,
  parisMidnightUtc,
  pendingClients,
  REPORT_STATUSES,
  reportMonth,
  type ReportClient,
  type ReportCounts,
  type ReportMonth,
} from "@/lib/monthly-report";
import { parisToday } from "@/lib/site-extras";
import { adminDb } from "@/lib/supabase/admin";

export type ClientReport = {
  businessId: string;
  name: string;
  status: string;
  text: string;
  weak: boolean;
  /** ISO : moment où le bilan a été marqué envoyé ; null = pas encore envoyé. */
  sentAt: string | null;
  /** true si le texte contient la comparaison avec le mois précédent. */
  compared: boolean;
};

export type MonthlyReports = { period: ReportMonth; monthLabel: string; reports: ClientReport[] };

type DbError = { message: string };
type Page = { data: unknown[] | null; error: DbError | null };
const SIZE = 1000;
const CHUNK = 100;

/** Lit toutes les pages (PostgREST plafonne à 1000 lignes) ; la requête doit avoir un ordre explicite et stable. */
async function readAll<T>(page: (from: number, to: number) => PromiseLike<Page>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; from < 100_000; from += SIZE) {
    const { data, error } = await page(from, from + SIZE - 1);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < SIZE) return rows;
  }
  throw new Error("Plus de 100 000 lignes : lecture interrompue plutôt que tronquée.");
}

const chunks = <T,>(items: T[]): T[][] => Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, i) => items.slice(i * CHUNK, (i + 1) * CHUNK));

type Totals = { current: ReportCounts; prevVisits: number };
const CLICK_FIELD: Record<string, keyof ReportCounts | undefined> = { CALL: "calls", DIRECTIONS: "directions", BOOKING: "bookings", CONTACT: "contacts" };

/**
 * Bilans du mois de Paris précédent pour les clients ACTIVE / PAST_DUE (tous, ou un seul si `onlyId`).
 * Lecture seule. Toute erreur (migration 025 absente, base illisible) lève : l'appelant l'affiche, jamais de chiffres devinés.
 */
export async function getMonthlyReports(now = new Date(), onlyId?: string): Promise<MonthlyReports> {
  const db = adminDb();
  const period = reportMonth(now);
  const label = monthName(period.month);
  const prevLabel = monthName(period.prevMonth);
  if (!label || !prevLabel) throw new Error("Mois illisible.");

  const clients = await readAll<{ id: string; name: string; status: string }>((a, z) => {
    let q = db.from("businesses").select("id, name, status").in("status", [...REPORT_STATUSES]);
    if (onlyId) q = q.eq("id", onlyId);
    return q.order("id").range(a, z);
  });
  const ids = clients.map((c) => c.id);

  const totals = new Map<string, Totals>(ids.map((id) => [id, { current: { ...EMPTY_COUNTS }, prevVisits: 0 }]));
  const trialStart = new Map<string, string>();
  const sent = new Map<string, string>();
  // Instants UTC des minuits de Paris (heure d'été / d'hiver) pour les devis.
  const toIso = parisMidnightUtc(period.end).toISOString();
  const currentStartIso = parisMidnightUtc(period.start).toISOString();

  for (const group of chunks(ids)) {
    const [visits, clicks, quotes, history, reports] = await Promise.all([
      readAll<{ business_id: string; day: string; visits: number }>((a, z) =>
        db.from("site_visits").select("business_id, day, visits").in("business_id", group).gte("day", period.prevStart).lt("day", period.end).order("business_id").order("day").range(a, z),
      ),
      readAll<{ business_id: string; day: string; kind: string; clicks: number }>((a, z) =>
        db.from("site_clicks").select("business_id, day, kind, clicks").in("business_id", group).gte("day", period.start).lt("day", period.end).order("business_id").order("day").order("kind").range(a, z),
      ),
      readAll<{ id: string; business_id: string; created_at: string }>((a, z) =>
        db.from("quote_requests").select("id, business_id, created_at").in("business_id", group).neq("status", "SPAM").gte("created_at", currentStartIso).lt("created_at", toIso).order("id").range(a, z),
      ),
      readAll<{ id: string; business_id: string; changed_at: string }>((a, z) =>
        db.from("status_history").select("id, business_id, changed_at").in("business_id", group).eq("to_status", "TRIAL").order("id").range(a, z),
      ),
      readAll<{ business_id: string; sent_at: string }>((a, z) =>
        db.from("monthly_reports").select("business_id, sent_at").in("business_id", group).eq("month", period.month).order("business_id").range(a, z),
      ),
    ]);
    for (const v of visits) {
      const t = totals.get(v.business_id);
      if (!t) continue;
      if (v.day >= period.start) t.current.visits += v.visits;
      else t.prevVisits += v.visits;
    }
    for (const c of clicks) {
      const field = CLICK_FIELD[c.kind];
      const t = totals.get(c.business_id);
      if (field && t) t.current[field] += c.clicks;
    }
    for (const q of quotes) {
      // Garde de sécurité : le jour de Paris de la demande doit appartenir au mois résumé.
      const day = parisToday(new Date(q.created_at));
      const t = totals.get(q.business_id);
      if (t && day >= period.start && day < period.end) t.current.quotes += 1;
    }
    for (const h of history) {
      const known = trialStart.get(h.business_id);
      if (!known || Date.parse(h.changed_at) < Date.parse(known)) trialStart.set(h.business_id, h.changed_at); // premier passage en TRIAL
    }
    for (const r of reports) sent.set(r.business_id, r.sent_at);
  }

  const brandName = env().BRAND_NAME;
  const reports: ClientReport[] = clients
    .map((c) => {
      const t = totals.get(c.id)!;
      const compared = onlineAllOfMonth(trialStart.get(c.id) ?? null, period.prevStart);
      const built = buildMonthlyReport({ ...t.current, monthLabel: label, prevMonthLabel: compared ? prevLabel : null, prevVisits: compared ? t.prevVisits : null, brandName });
      return { businessId: c.id, name: c.name, status: c.status, text: built.text, weak: built.weak, sentAt: sent.get(c.id) ?? null, compared };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "fr") || a.businessId.localeCompare(b.businessId));
  return { period, monthLabel: label, reports };
}

/** Clients dont le bilan n'est pas encore marqué envoyé. */
export function pendingFrom(data: MonthlyReports): ReportClient[] {
  return pendingClients(
    data.reports.map((r) => ({ id: r.businessId, name: r.name })),
    new Set(data.reports.filter((r) => r.sentAt).map((r) => r.businessId)),
  );
}
