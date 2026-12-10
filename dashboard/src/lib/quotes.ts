import "server-only";

import { QUOTE_STATUSES, type QuoteStatus } from "@/lib/quote-constants";
import { adminDb } from "@/lib/supabase/admin";

/**
 * Demandes de devis reçues via le site d'un commerce (migration 012, table quote_requests).
 * Lecture seule ici (clé secrète, serveur uniquement) ; le changement de statut passe par
 * `quote-actions.ts`. Toujours appeler requireAdmin() avant.
 */

export type QuoteRequest = {
  id: string;
  createdAt: string;
  name: string;
  phone: string | null;
  email: string | null;
  service: string | null;
  message: string;
  status: QuoteStatus;
  handledAt: string | null;
  /** Envoi de l'e-mail au commerçant (migration 031) ; null si pas encore envoyé ou colonne absente. */
  notifiedAt: string | null;
  /** Tentatives d'envoi (migration 031) ; 0 si colonne absente. */
  notifyAttempts: number;
};

type Row = {
  id: string;
  created_at: string;
  name: string;
  phone: string | null;
  email: string | null;
  service: string | null;
  message: string;
  status: string;
  handled_at: string | null;
  notified_at?: string | null;
  notify_attempts?: number | null;
};

const isStatus = (value: string): value is QuoteStatus => (QUOTE_STATUSES as readonly string[]).includes(value);

/** Les 100 dernières demandes d'un commerce. `available: false` si la migration 012 n'est pas appliquée. */
export async function listQuoteRequests(businessId: string): Promise<{ available: boolean; items: QuoteRequest[] }> {
  const base = "id, created_at, name, phone, email, service, message, status, handled_at";
  const query = (columns: string) =>
    adminDb().from("quote_requests").select(columns).eq("business_id", businessId).order("created_at", { ascending: false }).limit(100);
  let { data, error } = await query(`${base}, notified_at, notify_attempts`);
  // Migration 031 non appliquée : ancienne sélection.
  if (error?.code === "42703") ({ data, error } = await query(base));
  if (error) {
    if (error.code === "42P01" || error.code === "PGRST205") return { available: false, items: [] };
    console.error("[quotes] lecture :", error.message);
    throw new Error("Lecture des demandes de devis impossible.");
  }
  const items = ((data ?? []) as unknown as Row[]).flatMap((row) =>
    isStatus(row.status)
      ? [
          {
            id: row.id,
            createdAt: row.created_at,
            name: row.name,
            phone: row.phone,
            email: row.email,
            service: row.service,
            message: row.message,
            status: row.status,
            handledAt: row.handled_at,
            notifiedAt: row.notified_at ?? null,
            notifyAttempts: row.notify_attempts ?? 0,
          },
        ]
      : [],
  );
  return { available: true, items };
}

export type NewQuotesSummary = {
  /** Nombre total de demandes NEW (plafonné à 1000 lignes lues). */
  total: number;
  /** Par commerce, de la plus récente à la plus ancienne. */
  byBusiness: { businessId: string; name: string; count: number }[];
};

/** Demandes NEW de tous les commerces, pour « Aujourd'hui ». Absent (migration non appliquée) = zéro. */
export async function getNewQuotesSummary(): Promise<NewQuotesSummary> {
  const db = adminDb();
  const { data, error } = await db
    .from("quote_requests")
    .select("business_id")
    .eq("status", "NEW")
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) {
    if (error.code !== "42P01" && error.code !== "PGRST205") console.error("[quotes] résumé :", error.message);
    return { total: 0, byBusiness: [] };
  }
  const counts = new Map<string, number>();
  for (const row of (data ?? []) as { business_id: string }[]) counts.set(row.business_id, (counts.get(row.business_id) ?? 0) + 1);
  if (counts.size === 0) return { total: 0, byBusiness: [] };

  const { data: names, error: namesError } = await db.from("businesses").select("id, name").in("id", [...counts.keys()]);
  if (namesError) console.error("[quotes] noms :", namesError.message);
  const nameOf = new Map(((names ?? []) as { id: string; name: string }[]).map((b) => [b.id, b.name]));
  return {
    total: [...counts.values()].reduce((n, c) => n + c, 0),
    byBusiness: [...counts.entries()].map(([businessId, count]) => ({ businessId, name: nameOf.get(businessId) ?? "Commerce", count })),
  };
}

/** Adresse de réception des devis du commerce ; null si absente ou migration 031 non appliquée. Appeler requireAdmin() avant. */
export async function getQuoteNotifyEmail(businessId: string): Promise<string | null> {
  const { data, error } = await adminDb().from("businesses").select("quote_notify_email").eq("id", businessId).maybeSingle();
  if (error) {
    if (error.code !== "42703") console.error("[quotes] adresse de réception :", error.code ?? "erreur");
    return null;
  }
  return (data as { quote_notify_email: string | null } | null)?.quote_notify_email ?? null;
}
