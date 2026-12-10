"use server";

/** Comparateur ancien site / démo : mesure à la demande, rien n'est stocké (pas de revalidatePath). */

import { z } from "zod";

import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { compareErrorMessage, compareSchema, type CompareResult } from "@/lib/compare";

export type CompareActionResult = { ok: true; data: CompareResult } | { ok: false; error: string };

const slugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,80}$/);

export async function measureOldSite(slug: string): Promise<CompareActionResult> {
  const admin = await requireAdmin();
  const parsed = slugSchema.safeParse(slug);
  if (!parsed.success) return { ok: false, error: "Commerce invalide." };

  try {
    // PageSpeed peut prendre jusqu'à ~60 s (deux mesures en parallèle) : délai propre à cet appel.
    const raw = await callApi<unknown>(`/businesses/${encodeURIComponent(parsed.data)}/old-site-audit`, {
      method: "POST",
      admin: admin.email,
      timeoutMs: 100_000,
    });
    const data = compareSchema.safeParse(raw);
    if (!data.success) return { ok: false, error: "Réponse inattendue du backend." };
    return { ok: true, data: data.data };
  } catch (error) {
    if (error instanceof ApiError) return { ok: false, error: compareErrorMessage(error.status, error.detail) };
    return { ok: false, error: "Mesure impossible pour le moment." };
  }
}
