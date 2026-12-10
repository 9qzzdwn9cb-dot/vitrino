import "server-only";

import {
  addDays,
  buildSends,
  HEALTH_STATUSES,
  siteHealth,
  type BusinessInfo,
  type ClickDay,
  type Health,
  type HealthBusiness,
  type MessageRow,
  type Send,
  type TaskRow,
  type TrialRow,
  type VisitDay,
} from "@/lib/performance";
import { parisDayOf } from "@/lib/radar";
import { adminDb } from "@/lib/supabase/admin";

export type PerformanceData = { sends: Send[]; health: Health | null; error: string | null };

type DbError = { code?: string; message: string };
type Page = { data: unknown[] | null; error: DbError | null };
const SIZE = 1000;

/** Lit toutes les pages (PostgREST plafonne à 1000 lignes) ; la requête doit avoir un ordre explicite. */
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

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Lectures seules. Toute erreur devient un message lisible, jamais une exception. */
export async function getPerformance(now = new Date()): Promise<PerformanceData> {
  try {
    const db = adminDb();
    const today = parisDayOf(now);

    const [tasks, outbound, inbound, trials, infos, healthRows] = await Promise.all([
      readAll<{ id: string; business_id: string; payload: Record<string, unknown> | null }>((a, z) =>
        db.from("agent_tasks").select("id, business_id, payload").eq("action_type", "SEND_MESSAGE").eq("status", "EXECUTED").order("id").range(a, z),
      ),
      readAll<{ id: string; business_id: string; channel: string | null; content: string; created_at: string }>((a, z) =>
        db.from("messages").select("id, business_id, channel, content, created_at").eq("direction", "OUTBOUND").eq("channel", "SMS").order("id").range(a, z),
      ),
      readAll<{ id: string; business_id: string; channel: string | null; content: string; created_at: string }>((a, z) =>
        db.from("messages").select("id, business_id, channel, content, created_at").eq("direction", "INBOUND").order("id").range(a, z),
      ),
      readAll<{ id: string; business_id: string; changed_at: string }>((a, z) =>
        db.from("status_history").select("id, business_id, changed_at").eq("to_status", "TRIAL").order("id").range(a, z),
      ),
      readAll<{ id: string; niche: string | null; city: string | null }>((a, z) =>
        db.from("businesses").select("id, niche, city:raw_data->>city").order("id").range(a, z),
      ),
      readAll<{ id: string; slug: string | null; name: string; status: string; status_changed_at: string | null; site_config: unknown }>((a, z) =>
        db.from("businesses").select("id, slug, name, status, status_changed_at, site_config").in("status", [...HEALTH_STATUSES]).order("id").range(a, z),
      ),
    ]);
    const [visitRows, clickRows] = await Promise.all([
      readAll<{ business_id: string; day: string; visits: number }>((a, z) =>
        db.from("site_visits").select("business_id, day, visits").gte("day", addDays(today, -2)).order("business_id").order("day").range(a, z),
      ),
      readAll<{ business_id: string; day: string; kind: string; clicks: number }>((a, z) =>
        db.from("site_clicks").select("business_id, day, kind, clicks").gte("day", addDays(today, -29)).order("business_id").order("day").order("kind").range(a, z),
      ),
    ]);

    const taskRows: TaskRow[] = tasks.map((t) => ({
      businessId: t.business_id,
      angle: str(t.payload?.angle),
      channel: str(t.payload?.channel),
    }));
    const messages: MessageRow[] = [
      ...outbound.map((m) => ({ businessId: m.business_id, direction: "OUTBOUND" as const, channel: m.channel, content: m.content ?? "", createdAt: m.created_at })),
      ...inbound.map((m) => ({ businessId: m.business_id, direction: "INBOUND" as const, channel: m.channel, content: m.content ?? "", createdAt: m.created_at })),
    ];
    const trialRows: TrialRow[] = trials.map((t) => ({ businessId: t.business_id, changedAt: t.changed_at }));
    const businesses: BusinessInfo[] = infos.map((b) => ({ id: b.id, niche: b.niche, city: b.city }));
    const sends = buildSends({ tasks: taskRows, messages, trials: trialRows, businesses }, now);

    const hb: HealthBusiness[] = healthRows.map((b) => ({
      id: b.id,
      slug: b.slug,
      name: b.name,
      status: b.status,
      statusChangedAt: b.status_changed_at,
      siteConfig: b.site_config,
    }));
    const visits: VisitDay[] = visitRows.map((v) => ({ businessId: v.business_id, day: v.day, visits: v.visits }));
    const clicks: ClickDay[] = clickRows.map((c) => ({ businessId: c.business_id, day: c.day, clicks: c.clicks }));
    return { sends, health: siteHealth(hb, visits, clicks, now), error: null };
  } catch (e) {
    console.error("[dashboard] performance :", e instanceof Error ? e.message : e);
    return { sends: [], health: null, error: "Lecture impossible : les statistiques ne peuvent pas être calculées pour le moment." };
  }
}
