import "server-only";

import { env } from "@/lib/env";
import { getClients } from "@/lib/clients-server";
import { addDays, parisToday } from "@/lib/site-extras";
import {
  buildReferralMessage,
  daysSinceClient,
  isReferralVisible,
  referralAvailableOn,
  REFERRAL_TODAY_UNTIL_DAY,
  type ReferralClient,
  REFERRAL_STATS_DAYS,
} from "@/lib/referral";
import { adminDb } from "@/lib/supabase/admin";

export type ReferralItem = {
  businessId: string;
  name: string;
  /** Jours de Paris depuis le premier passage en ACTIVE. */
  days: number;
  /** « YYYY-MM-DD » : premier jour où la demande est proposée. */
  availableOn: string;
  /** La demande est proposée (J+30 passé). */
  visible: boolean;
  /** ISO : moment du marquage « envoyée » ; null = pas encore envoyée. */
  sentAt: string | null;
  /** Texte à copier ; vide tant que la demande n'est pas proposée. */
  text: string;
  /** true si les chiffres n'ont pas pu être lus : la phrase des chiffres est omise. */
  statsFailed: boolean;
};

type DbError = { message: string };
type Page = { data: unknown[] | null; error: DbError | null };
const SIZE = 1000;
const CHUNK = 100;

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

/**
 * Demandes de parrainage des clients ACTIVE (tous, ou un seul si `onlyId`). Lecture seule.
 * Opposition lue comme la section Clients (échec fermé) ; une lecture indispensable en erreur (historique, marquages)
 * lève : l'appelant l'affiche, jamais d'éligibilité devinée. Chiffres en erreur : phrase omise, jamais un faux 0.
 */
export async function getReferrals(now = new Date(), onlyId?: string): Promise<ReferralItem[]> {
  const clients = await getClients(now);
  if (clients.error) throw new Error(clients.error);
  const active = clients.items.filter((c) => c.status === "ACTIVE" && (!onlyId || c.id === onlyId));
  if (active.length === 0) return [];
  // Liste d'opposition illisible ou absente : aucune demande, et l'appelant affiche « indisponible » (échec fermé).
  if (clients.dncUnreadable || clients.dncMissing) throw new Error("Liste d'opposition illisible : parrainage indisponible.");

  const db = adminDb();
  const ids = active.map((c) => c.id);
  const since = new Map<string, string>();
  const sent = new Map<string, string>();
  for (const group of chunks(ids)) {
    const [history, requests] = await Promise.all([
      readAll<{ id: string; business_id: string; changed_at: string }>((a, z) =>
        db.from("status_history").select("id, business_id, changed_at").in("business_id", group).eq("to_status", "ACTIVE").order("id").range(a, z),
      ),
      readAll<{ business_id: string; sent_at: string }>((a, z) =>
        db.from("referral_requests").select("business_id, sent_at").in("business_id", group).order("business_id").range(a, z),
      ),
    ]);
    for (const h of history) {
      const known = since.get(h.business_id);
      if (!known || Date.parse(h.changed_at) < Date.parse(known)) since.set(h.business_id, h.changed_at); // premier passage en ACTIVE
    }
    for (const r of requests) sent.set(r.business_id, r.sent_at);
  }

  // Chiffres des 30 derniers jours de Paris, seulement pour les fiches dont la demande est proposée.
  const today = parisToday(now);
  const from = addDays(today, -(REFERRAL_STATS_DAYS - 1));
  const shown = active.filter((c) => isReferralVisible({ status: c.status, sinceIso: since.get(c.id) ?? null, optedOut: c.optedOut, dncUnreadable: false, sent: sent.has(c.id), now }));
  const visits = new Map<string, number>();
  const calls = new Map<string, number>();
  const failed = new Set<string>();
  for (const group of chunks(shown.map((c) => c.id))) {
    try {
      const [v, k] = await Promise.all([
        readAll<{ business_id: string; visits: number }>((a, z) =>
          db.from("site_visits").select("business_id, day, visits").in("business_id", group).gte("day", from).lte("day", today).order("business_id").order("day").range(a, z),
        ),
        readAll<{ business_id: string; clicks: number }>((a, z) =>
          db.from("site_clicks").select("business_id, day, kind, clicks").in("business_id", group).eq("kind", "CALL").gte("day", from).lte("day", today).order("business_id").order("day").order("kind").range(a, z),
        ),
      ]);
      for (const r of v) visits.set(r.business_id, (visits.get(r.business_id) ?? 0) + r.visits);
      for (const r of k) calls.set(r.business_id, (calls.get(r.business_id) ?? 0) + r.clicks);
    } catch (e) {
      console.error("[parrainage] chiffres :", e instanceof Error ? e.message : e);
      for (const id of group) failed.add(id);
    }
  }

  const brandName = env().BRAND_NAME;
  const shownIds = new Set(shown.map((c) => c.id));
  const items: ReferralItem[] = [];
  for (const c of active) {
    const sinceIso = since.get(c.id) ?? null;
    const days = daysSinceClient(sinceIso, now);
    const availableOn = referralAvailableOn(sinceIso);
    if (days === null || availableOn === null || c.optedOut) continue; // date client inconnue ou opposition : rien
    const visible = shownIds.has(c.id);
    const statsFailed = failed.has(c.id);
    items.push({
      businessId: c.id,
      name: c.name,
      days,
      availableOn,
      visible,
      sentAt: sent.get(c.id) ?? null,
      text: visible ? buildReferralMessage({ days, visits: statsFailed ? null : (visits.get(c.id) ?? 0), calls: statsFailed ? null : (calls.get(c.id) ?? 0), brandName }) : "",
      statsFailed,
    });
  }
  return items.sort((a, b) => a.name.localeCompare(b.name, "fr") || a.businessId.localeCompare(b.businessId));
}

/** Fiches à rappeler dans « Aujourd'hui » : proposées, pas encore envoyées, entre J+30 et J+60 inclus. */
export function dueFrom(items: ReferralItem[]): ReferralClient[] {
  return items.filter((i) => i.visible && !i.sentAt && i.days <= REFERRAL_TODAY_UNTIL_DAY).map((i) => ({ id: i.businessId, name: i.name }));
}
