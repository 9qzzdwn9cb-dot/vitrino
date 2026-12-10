"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { requireAdmin } from "@/lib/auth";
import { revalidateSite } from "@/lib/revalidate-site";
import { availableTransitions, targetStatus, TRANSITIONS, type Status, type TransitionName } from "@/lib/status";
import { adminDb } from "@/lib/supabase/admin";

export type ActionResult = { ok: true; message: string } | { ok: false; message: string };

const inputSchema = z.object({
  businessId: z.uuid(),
  transition: z.enum(Object.keys(TRANSITIONS) as [TransitionName, ...TransitionName[]]),
});

export async function changeStatus(businessId: string, transition: TransitionName): Promise<ActionResult> {
  await requireAdmin();
  const input = inputSchema.safeParse({ businessId, transition });
  if (!input.success) return { ok: false, message: "Requête invalide." };

  const db = adminDb();
  const { data: business, error } = await db
    .from("businesses")
    .select("id, slug, status, custom_domain, hero:site_config->hero")
    .eq("id", input.data.businessId)
    .maybeSingle();
  if (error || !business) return { ok: false, message: "Commerce introuvable." };

  const current = business.status as Status;
  if (!availableTransitions(current).includes(input.data.transition)) {
    return { ok: false, message: `Action impossible depuis le statut ${current}.` };
  }
  const next = targetStatus(input.data.transition, !!business.hero);

  // Mise à jour conditionnelle : échoue si le statut a changé entre-temps (autre onglet, agent).
  const { data: updated, error: updateError } = await db
    .from("businesses")
    .update({ status: next })
    .eq("id", business.id)
    .eq("status", current)
    .select("id");
  if (updateError) {
    console.error("[dashboard] changeStatus :", updateError);
    return { ok: false, message: "Échec de la mise à jour, réessayez." };
  }
  if (!updated?.length) return { ok: false, message: "Le statut a changé entre-temps, rechargez la page." };

  await revalidateSite(business.slug, business.custom_domain);
  revalidatePath("/");
  revalidatePath("/pipeline");
  revalidatePath(`/commerces/${business.id}`);
  return { ok: true, message: `${TRANSITIONS[input.data.transition].label} : fait.` };
}
