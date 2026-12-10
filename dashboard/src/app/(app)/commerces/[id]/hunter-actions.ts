"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { requireAdmin } from "@/lib/auth";
import { adminDb } from "@/lib/supabase/admin";

export async function markSiretVerified(businessId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const id = z.uuid().safeParse(businessId);
  if (!id.success) return { ok: false, message: "Requête invalide." };

  const { data, error } = await adminDb()
    .from("businesses")
    .update({ siret_status: "VERIFIED" })
    .eq("id", id.data)
    .eq("siret_status", "TO_VERIFY")
    .not("siret", "is", null) // sans SIRET (ajout manuel sans correspondance, opposition au registre), rien à vérifier
    .select("id, siret")
    .maybeSingle();
  if (error) {
    console.error("[dashboard] markSiretVerified :", error);
    return { ok: false, message: "Échec : la migration 011 est-elle appliquée ?" };
  }
  if (!data) return { ok: false, message: "SIRET absent, déjà vérifié ou commerce introuvable." };

  const { error: noteError } = await adminDb()
    .from("crm_events")
    .insert({
      business_id: data.id,
      kind: "NOTE",
      content: `SIRET vérifié manuellement (${data.siret ?? "inconnu"}) par ${admin.email}`,
      created_by: admin.email,
    });
  if (noteError) console.error("[dashboard] markSiretVerified : journal CRM", noteError);

  revalidatePath(`/commerces/${data.id}`);
  revalidatePath("/pipeline");
  return { ok: true, message: "SIRET marqué comme vérifié." };
}
