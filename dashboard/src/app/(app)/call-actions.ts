"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { requireAdmin } from "@/lib/auth";
import { adminDb } from "@/lib/supabase/admin";

/** « Appelé » : journalise l'appel (crm_events CALL) ; le commerce quitte la liste « À appeler ». */
export async function markCalled(businessId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const id = z.uuid().safeParse(businessId);
  if (!id.success) return { ok: false, message: "Requête invalide." };

  const { error } = await adminDb().from("crm_events").insert({
    business_id: id.data,
    kind: "CALL",
    content: "Appel (liste À appeler)",
    created_by: admin.email,
    occurred_at: new Date().toISOString(),
  });
  if (error) {
    console.error("[dashboard] markCalled :", error);
    return { ok: false, message: "Échec : la migration 009 (CRM) est-elle appliquée ?" };
  }
  revalidatePath("/");
  revalidatePath(`/commerces/${id.data}`);
  return { ok: true, message: "Appel enregistré." };
}
