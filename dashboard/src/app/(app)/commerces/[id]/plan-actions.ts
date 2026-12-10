"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { requireAdmin } from "@/lib/auth";
import { PLAN_LABELS, PLANS } from "@/lib/plan";
import { revalidateSite } from "@/lib/revalidate-site";
import { adminDb } from "@/lib/supabase/admin";

const inputSchema = z.object({ businessId: z.uuid(), plan: z.enum(PLANS).nullable() });

export async function setPlan(businessId: string, plan: string | null): Promise<ActionResult> {
  await requireAdmin();
  const input = inputSchema.safeParse({ businessId, plan });
  if (!input.success) return { ok: false, message: "Requête invalide." };

  const db = adminDb();
  const { data, error } = await db
    .from("businesses")
    .update({ plan: input.data.plan })
    .eq("id", input.data.businessId)
    .select("id, slug, custom_domain")
    .maybeSingle();
  if (error) {
    console.error("[dashboard] setPlan :", error);
    return { ok: false, message: "Échec : la migration 010 est-elle appliquée ?" };
  }
  if (!data) return { ok: false, message: "Commerce introuvable." };

  await revalidateSite(data.slug, data.custom_domain);
  revalidatePath(`/commerces/${data.id}`);
  revalidatePath("/");
  revalidatePath("/commerces");
  return { ok: true, message: `Formule : ${input.data.plan ? PLAN_LABELS[input.data.plan] : "non définie (traitée comme Essentiel)"}.` };
}
