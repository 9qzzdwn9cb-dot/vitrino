"use server";

/** Budget mensuel des API : le QG n'écrit jamais en base, tout passe par l'API (validation côté backend). */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { MAX_MONTHLY_USD, MIN_MONTHLY_USD, parseBudget } from "@/lib/budget";

const settingsSchema = z.object({
  monthlyBudgetUsd: z
    .number()
    .min(MIN_MONTHLY_USD)
    .max(MAX_MONTHLY_USD)
    .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6),
  blockAtLimit: z.boolean(),
});

export async function saveBudgetSettings(input: { monthlyBudgetUsd: number; blockAtLimit: boolean }): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Budget invalide : entre 0,50 et 1 000 $, 2 décimales au plus." };
  try {
    const view = parseBudget(
      await callApi<unknown>("/budget/settings", { method: "PUT", body: parsed.data, admin: admin.email }),
    );
    revalidatePath("/finances");
    return { ok: true, message: view ? "Budget enregistré." : "Budget enregistré (réponse inattendue du backend)." };
  } catch (error) {
    return { ok: false, message: error instanceof ApiError ? error.message : "Enregistrement impossible." };
  }
}
