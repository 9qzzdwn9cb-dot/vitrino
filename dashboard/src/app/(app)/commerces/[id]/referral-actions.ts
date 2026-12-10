"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { requireAdmin } from "@/lib/auth";
import { getReferrals } from "@/lib/referral-server";
import { adminDb } from "@/lib/supabase/admin";

const idSchema = z.uuid();

function refresh(businessId: string) {
  revalidatePath(`/commerces/${businessId}`);
  revalidatePath("/");
}

/** Marque la demande de parrainage comme envoyée (idempotent) ; réservé aux clients ACTIVE. */
export async function markReferralSent(businessId: string): Promise<ActionResult> {
  await requireAdmin();
  const id = idSchema.safeParse(businessId);
  if (!id.success) return { ok: false, message: "Requête invalide." };
  const db = adminDb();
  const { data, error } = await db.from("businesses").select("status").eq("id", id.data).maybeSingle();
  if (error) return { ok: false, message: "Lecture impossible : réessayez dans un instant." };
  if (!data) return { ok: false, message: "Commerce introuvable." };
  if (data.status !== "ACTIVE") return { ok: false, message: "Le parrainage concerne seulement les clients actifs." };
  // Même règle que l'affichage : J+30 passé, aucune opposition, liste d'opposition lisible.
  let eligible = false;
  try {
    eligible = (await getReferrals(new Date(), id.data)).some((r) => r.businessId === id.data && r.visible);
  } catch (e) {
    console.error("[parrainage] éligibilité :", e instanceof Error ? e.message : e);
    return { ok: false, message: "Vérification impossible : réessayez dans un instant." };
  }
  if (!eligible) return { ok: false, message: "Demande de parrainage non proposée pour ce client." };
  const { error: writeError } = await db.from("referral_requests").upsert({ business_id: id.data }, { onConflict: "business_id", ignoreDuplicates: true });
  if (writeError) {
    console.error("[parrainage] marquage :", writeError.message);
    return { ok: false, message: "Enregistrement impossible : migration 028 appliquée ?" };
  }
  refresh(id.data);
  return { ok: true, message: "Demande marquée comme envoyée." };
}

/** Annule le marquage « envoyée », quel que soit le statut actuel du commerce. */
export async function unmarkReferralSent(businessId: string): Promise<ActionResult> {
  await requireAdmin();
  const id = idSchema.safeParse(businessId);
  if (!id.success) return { ok: false, message: "Requête invalide." };
  const { error } = await adminDb().from("referral_requests").delete().eq("business_id", id.data);
  if (error) {
    console.error("[parrainage] annulation :", error.message);
    return { ok: false, message: "Annulation impossible." };
  }
  refresh(id.data);
  return { ok: true, message: "Envoi annulé." };
}
