import "server-only";

import { PLANS, type Plan } from "@/lib/plan";
import { adminDb } from "@/lib/supabase/admin";

export type PlanInfo = {
  /** false : colonne `plan` absente (migration 010 non appliquée). */
  available: boolean;
  plan: Plan | null;
};

export async function getPlan(businessId: string): Promise<PlanInfo> {
  const { data, error } = await adminDb().from("businesses").select("plan").eq("id", businessId).maybeSingle();
  if (error) {
    // Seule l'absence de la colonne (migration 010 non appliquée) masque le sélecteur ; le reste est une vraie panne.
    if (error.code === "42703" || error.code === "PGRST204" || /column .*plan.* does not exist/i.test(error.message)) {
      return { available: false, plan: null };
    }
    console.error("[dashboard] lecture de la formule :", error);
    throw new Error("Lecture de la formule impossible.");
  }
  const value = (data as { plan?: string | null } | null)?.plan;
  const plan = PLANS.find((p) => p === value) ?? null;
  return { available: true, plan };
}
