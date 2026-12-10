import "server-only";

import { isContactStatus, type ContactRequest } from "@/lib/contact-requests-view";
import { adminDb } from "@/lib/supabase/admin";

/**
 * Messages du formulaire de contact de la page d'accueil de l'agence (migration 033, table contact_requests).
 * Lecture seule ici (clé secrète, serveur uniquement) ; le changement de statut passe par `contacts/actions.ts`.
 * Toujours appeler requireAdmin() avant. Table absente (migration non appliquée) : liste vide.
 */

type Row = {
  id: string;
  created_at: string;
  name: string;
  business_name: string | null;
  phone: string | null;
  email: string | null;
  message: string;
  status: string;
  handled_at: string | null;
};

const PAGE = 1000;
const MAX_ROWS = 2000;
const isMissingTable = (code: string | undefined) => code === "42P01" || code === "PGRST205";

/** Messages récents d'abord (pagination `.range()`, ordre explicite). `available: false` si la table est absente. */
export async function listContactRequests(): Promise<{ available: boolean; items: ContactRequest[] }> {
  const rows: Row[] = [];
  for (let start = 0; start < MAX_ROWS; start += PAGE) {
    const { data, error } = await adminDb()
      .from("contact_requests")
      .select("id, created_at, name, business_name, phone, email, message, status, handled_at")
      .order("created_at", { ascending: false })
      .order("id")
      .range(start, start + PAGE - 1);
    if (error) {
      if (isMissingTable(error.code)) return { available: false, items: [] };
      console.error("[contacts] lecture :", error.message);
      throw new Error("Lecture des messages de contact impossible.");
    }
    const batch = (data ?? []) as unknown as Row[];
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }
  const items = rows.flatMap((row) =>
    isContactStatus(row.status)
      ? [{ id: row.id, createdAt: row.created_at, name: row.name, businessName: row.business_name, phone: row.phone, email: row.email, message: row.message, status: row.status, handledAt: row.handled_at }]
      : [],
  );
  return { available: true, items };
}

/** Nombre de messages NEW, pour « Aujourd'hui ». Table absente ou illisible : 0. */
export async function countNewContactRequests(): Promise<number> {
  const { count, error } = await adminDb().from("contact_requests").select("id", { count: "exact", head: true }).eq("status", "NEW");
  if (error) {
    if (!isMissingTable(error.code)) console.error("[contacts] comptage :", error.message);
    return 0;
  }
  return count ?? 0;
}
