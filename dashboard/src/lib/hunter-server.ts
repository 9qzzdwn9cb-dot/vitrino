import "server-only";

import { isMissingHunterColumn, smsBlockReason, type SiretStatus } from "@/lib/hunter";
import { adminDb } from "@/lib/supabase/admin";

type Info = { phone: string | null; siretStatus: SiretStatus };

/** Téléphone + état du SIRET des commerces (colonne siret_status absente = VERIFIED). Erreur de lecture : exception. */
export async function getSmsInfo(ids: string[]): Promise<Map<string, Info>> {
  const out = new Map<string, Info>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const read = (columns: string) => adminDb().from("businesses").select(columns).in("id", chunk);
    let { data, error } = await read("id, phone, siret_status");
    if (error && isMissingHunterColumn(error)) ({ data, error } = await read("id, phone"));
    if (error) {
      console.error("[dashboard] lecture téléphone/SIRET :", error);
      throw new Error("Lecture du commerce impossible.");
    }
    for (const r of (data ?? []) as unknown as { id: string; phone: string | null; siret_status?: string | null }[]) {
      out.set(r.id, { phone: r.phone, siretStatus: r.siret_status === "TO_VERIFY" ? "TO_VERIFY" : "VERIFIED" });
    }
  }
  return out;
}

/** Blocage SMS pour un brouillon (commerce introuvable ou lecture impossible : bloqué, échec fermé). */
export async function draftBlockReason(businessId: string, to: string | null): Promise<string | null> {
  try {
    const info = (await getSmsInfo([businessId])).get(businessId);
    if (!info) return "Commerce introuvable.";
    return smsBlockReason({ phone: info.phone, to, siretStatus: info.siretStatus });
  } catch {
    return "Vérification du numéro impossible, réessayez.";
  }
}
