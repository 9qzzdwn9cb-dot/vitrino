import "server-only";

import { addDays, parisToday } from "@/lib/site-extras";
import { adminDb } from "@/lib/supabase/admin";

/**
 * Audience d'un site (visites + clics d'intention anonymes, migration 014) et bilan d'essai.
 * Lecture seule, clé secrète, serveur uniquement. Toujours appeler requireAdmin() avant.
 */

export const CLICK_KINDS = ["CALL", "DIRECTIONS", "BOOKING", "CONTACT"] as const;
export type ClickKind = (typeof CLICK_KINDS)[number];

export const CLICK_LABELS: Record<ClickKind, string> = {
  CALL: "Appeler",
  DIRECTIONS: "Itinéraire",
  BOOKING: "Réserver",
  CONTACT: "Contact",
};

export type Totals = { visits: number } & Record<ClickKind, number>;
const zero = (): Totals => ({ visits: 0, CALL: 0, DIRECTIONS: 0, BOOKING: 0, CONTACT: 0 });

const isKind = (value: string): value is ClickKind => (CLICK_KINDS as readonly string[]).includes(value);

type Rows = { visits: { day: string; visits: number }[]; clicks: { day: string; kind: string; clicks: number }[]; missing: boolean };

async function loadRows(businessId: string, from: string): Promise<Rows> {
  const db = adminDb();
  const [visitsRes, clicksRes] = await Promise.all([
    db.from("site_visits").select("day, visits").eq("business_id", businessId).gte("day", from).order("day", { ascending: false }).limit(1000),
    db.from("site_clicks").select("day, kind, clicks").eq("business_id", businessId).gte("day", from).order("day", { ascending: false }).limit(1000),
  ]);
  if (visitsRes.error) console.error("[clicks] site_visits :", visitsRes.error.message);
  const missing = !!clicksRes.error;
  if (clicksRes.error) console.error("[clicks] site_clicks indisponible (migration 014 ?) :", clicksRes.error.message);
  return { visits: visitsRes.data ?? [], clicks: missing ? [] : (clicksRes.data ?? []), missing };
}

function sumFrom(rows: Rows, from: string): Totals {
  const totals = zero();
  for (const v of rows.visits) if (v.day >= from) totals.visits += v.visits;
  for (const c of rows.clicks) if (c.day >= from && isKind(c.kind)) totals[c.kind] += c.clicks;
  return totals;
}

export type Audience = { d7: Totals; d30: Totals; missing: boolean };

/** Totaux sur 7 et 30 jours glissants (jour de Paris inclus). */
export async function getAudience(businessId: string): Promise<Audience> {
  const today = parisToday();
  const from30 = addDays(today, -29);
  const rows = await loadRows(businessId, from30);
  return { d7: sumFrom(rows, addDays(today, -6)), d30: sumFrom(rows, from30), missing: rows.missing };
}

export type TrialStats = {
  since: string;
  /** Début d'essai exact (ISO). */
  startedAt: string;
  visits: number;
  calls: number;
  directions: number;
  bookings: number;
  contacts: number;
  quotes: number;
  missing: boolean;
};

/** Bilan depuis le début de l'essai (dernier passage au statut TRIAL). null si aucune date connue. */
export async function trialReport(businessId: string): Promise<TrialStats | null> {
  const db = adminDb();
  const { data: history } = await db
    .from("status_history")
    .select("changed_at")
    .eq("business_id", businessId)
    .eq("to_status", "TRIAL")
    .order("changed_at", { ascending: false })
    .limit(1);
  let startedAt: string | null = history?.[0]?.changed_at ?? null;
  if (!startedAt) {
    const { data: business } = await db.from("businesses").select("status, status_changed_at").eq("id", businessId).maybeSingle();
    if (business?.status === "TRIAL") startedAt = business.status_changed_at ?? null;
  }
  if (!startedAt) return null;

  const since = parisToday(new Date(startedAt));
  const rows = await loadRows(businessId, since);
  const totals = sumFrom(rows, since);

  const quotesRes = await db
    .from("quote_requests")
    .select("created_at")
    .eq("business_id", businessId)
    .neq("status", "SPAM")
    .gte("created_at", `${addDays(since, -1)}T00:00:00Z`)
    .limit(1000);
  const quotes = quotesRes.error ? 0 : (quotesRes.data ?? []).filter((q) => parisToday(new Date(q.created_at)) >= since).length;

  return {
    since,
    startedAt,
    visits: totals.visits,
    calls: totals.CALL,
    directions: totals.DIRECTIONS,
    bookings: totals.BOOKING,
    contacts: totals.CONTACT,
    quotes,
    missing: rows.missing,
  };
}
