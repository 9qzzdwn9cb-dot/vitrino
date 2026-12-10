import "server-only";

import { getCommitments } from "@/lib/commitments-server";
import { isLate } from "@/lib/commitments";
import { activityRange, riskOf, isIncomplete, type OverviewInput, type Risk } from "@/lib/client-overview";
import type { ClientItem } from "@/lib/clients-server";
import { monthName, parisMidnightUtc, reportMonth } from "@/lib/monthly-report";
import { addDays, parisToday } from "@/lib/site-extras";
import { adminDb } from "@/lib/supabase/admin";

export type ClientOverview = { input: OverviewInput; risk: Risk; incomplete: boolean };
export type ClientOverviews = { byId: Map<string, ClientOverview>; reportMonthLabel: string };

type DbError = { message: string };
type Page = { data: unknown[] | null; error: DbError | null };
const SIZE = 1000;
const CHUNK = 200;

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

type Read<T> = { rows: T[]; failed: Set<string> };

/** Lit par lots d'ids ; un lot en erreur marque ses ids « indisponibles » (jamais un faux 0). */
async function readByIds<T>(label: string, ids: string[], query: (group: string[], a: number, z: number) => PromiseLike<Page>): Promise<Read<T>> {
  const rows: T[] = [];
  const failed = new Set<string>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const group = ids.slice(i, i + CHUNK);
    try {
      rows.push(...(await readAll<T>((a, z) => query(group, a, z))));
    } catch (e) {
      console.error(`[dashboard] clients, lecture ${label} :`, e instanceof Error ? e.message : e);
      for (const id of group) failed.add(id);
    }
  }
  return { rows, failed };
}

/** Enrichit les fiches (lecture seule). Toute lecture en erreur donne null pour la donnée concernée, la page ne plante pas. */
export async function getClientOverviews(items: ClientItem[], now: Date = new Date()): Promise<ClientOverviews> {
  const period = reportMonth(now);
  const reportMonthLabel = monthName(period.month) ?? period.month;
  const ids = items.map((i) => i.id);
  const clientIds = items.filter((i) => i.status !== "TRIAL").map((i) => i.id);
  const db = adminDb();
  const range = activityRange(now);
  const monthStart = `${parisToday(now).slice(0, 7)}-01`;
  const monthEnd = `${addDays(`${monthStart.slice(0, 7)}-28`, 4).slice(0, 8)}01`;
  const startIso = parisMidnightUtc(monthStart).toISOString();
  const endIso = parisMidnightUtc(monthEnd).toISOString();

  const [domains, history, visits, clicks, mods, reports, commitments] = await Promise.all([
    readByIds<{ id: string; custom_domain: string | null; custom_domain_confirmed_at: string | null }>("domaine", ids, (g, a, z) =>
      db.from("businesses").select("id, custom_domain, custom_domain_confirmed_at").in("id", g).order("id").range(a, z),
    ),
    readByIds<{ id: string; business_id: string; changed_at: string }>("historique", clientIds, (g, a, z) =>
      db.from("status_history").select("id, business_id, changed_at").in("business_id", g).eq("to_status", "ACTIVE").order("id").range(a, z),
    ),
    readByIds<{ business_id: string; day: string; visits: number }>("visites", ids, (g, a, z) =>
      db.from("site_visits").select("business_id, day, visits").in("business_id", g).gte("day", range.from).lte("day", range.to).order("business_id").order("day").range(a, z),
    ),
    readByIds<{ business_id: string; day: string; kind: string; clicks: number }>("clics", ids, (g, a, z) =>
      db.from("site_clicks").select("business_id, day, kind, clicks").in("business_id", g).gte("day", range.from).lte("day", range.to).order("business_id").order("day").order("kind").range(a, z),
    ),
    readByIds<{ id: string; business_id: string }>("modifications", ids, (g, a, z) =>
      db.from("commitments").select("id, business_id").in("business_id", g).eq("kind", "MODIFICATION").gte("received_at", startIso).lt("received_at", endIso).order("id").range(a, z),
    ),
    readByIds<{ business_id: string }>("bilans", clientIds, (g, a, z) =>
      db.from("monthly_reports").select("business_id").in("business_id", g).eq("month", period.month).order("business_id").range(a, z),
    ),
    getCommitments(),
  ]);

  const domainOf = new Map(domains.rows.map((r) => [r.id, { domain: r.custom_domain, confirmedAt: r.custom_domain_confirmed_at }]));
  const since = new Map<string, string>();
  for (const h of history.rows) {
    const known = since.get(h.business_id);
    if (!known || Date.parse(h.changed_at) < Date.parse(known)) since.set(h.business_id, h.changed_at);
  }
  const v30 = new Map<string, number>();
  const v3 = new Map<string, number>();
  for (const v of visits.rows) {
    v30.set(v.business_id, (v30.get(v.business_id) ?? 0) + v.visits);
    if (v.day >= range.last3From) v3.set(v.business_id, (v3.get(v.business_id) ?? 0) + v.visits);
  }
  const clickOf = new Map<string, { calls: number; directions: number; bookings: number; clicks30: number }>();
  for (const c of clicks.rows) {
    const t = clickOf.get(c.business_id) ?? { calls: 0, directions: 0, bookings: 0, clicks30: 0 };
    t.clicks30 += c.clicks;
    if (c.kind === "CALL") t.calls += c.clicks;
    else if (c.kind === "DIRECTIONS") t.directions += c.clicks;
    else if (c.kind === "BOOKING") t.bookings += c.clicks;
    clickOf.set(c.business_id, t);
  }
  const modCount = new Map<string, number>();
  for (const m of mods.rows) modCount.set(m.business_id, (modCount.get(m.business_id) ?? 0) + 1);
  const reportSent = new Set(reports.rows.map((r) => r.business_id));
  const open = new Map<string, { open: number; late: number }>();
  for (const c of commitments?.items ?? []) {
    if (!c.businessId || c.doneAt !== null) continue;
    const t = open.get(c.businessId) ?? { open: 0, late: 0 };
    t.open += 1;
    if (isLate(c, now)) t.late += 1;
    open.set(c.businessId, t);
  }

  const byId = new Map<string, ClientOverview>();
  for (const i of items) {
    const isClient = i.status !== "TRIAL";
    const input: OverviewInput = {
      status: i.status,
      plan: i.plan,
      trialDay: i.trialDay,
      clientSince: since.get(i.id) ?? null,
      visits30: visits.failed.has(i.id) ? null : (v30.get(i.id) ?? 0),
      visitsLast3: visits.failed.has(i.id) ? null : (v3.get(i.id) ?? 0),
      clicks: clicks.failed.has(i.id) ? null : { calls: 0, directions: 0, bookings: 0, clicks30: 0, ...clickOf.get(i.id) },
      modifications: mods.failed.has(i.id) ? null : (modCount.get(i.id) ?? 0),
      commitments: commitments ? (open.get(i.id) ?? { open: 0, late: 0 }) : null,
      reportSent: !isClient ? null : reports.failed.has(i.id) ? null : reportSent.has(i.id),
      domain: domains.failed.has(i.id) || !domainOf.has(i.id) ? null : (domainOf.get(i.id) ?? null),
    };
    byId.set(i.id, { input, risk: riskOf(input, now), incomplete: isIncomplete(input) || history.failed.has(i.id) });
  }
  return { byId, reportMonthLabel };
}
