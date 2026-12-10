"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { requireAdmin } from "@/lib/auth";
import { REPORT_STATUSES, reportMonth } from "@/lib/monthly-report";
import { adminDb } from "@/lib/supabase/admin";

const inputSchema = z.object({ businessId: z.uuid(), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });

/** Valide l'entrée, refuse tout mois autre que le mois résumé courant et tout statut hors ACTIVE / PAST_DUE. */
async function check(businessId: string, month: string): Promise<{ ok: true; businessId: string; month: string } | { ok: false; message: string }> {
  const input = inputSchema.safeParse({ businessId, month });
  if (!input.success) return { ok: false, message: "Requête invalide." };
  if (input.data.month !== reportMonth(new Date()).month) return { ok: false, message: "Seul le bilan du mois à envoyer peut être modifié." };
  const { data, error } = await adminDb().from("businesses").select("status").eq("id", input.data.businessId).maybeSingle();
  if (error) return { ok: false, message: "Lecture impossible : réessayez dans un instant." };
  if (!data) return { ok: false, message: "Commerce introuvable." };
  if (!(REPORT_STATUSES as readonly string[]).includes(String(data.status))) return { ok: false, message: "Le bilan concerne seulement les clients actifs." };
  return { ok: true, ...input.data };
}

function refresh(businessId: string) {
  revalidatePath(`/commerces/${businessId}`);
  revalidatePath("/");
}

export async function markMonthlyReportSent(businessId: string, month: string): Promise<ActionResult> {
  await requireAdmin();
  const c = await check(businessId, month);
  if (!c.ok) return c;
  const { error } = await adminDb().from("monthly_reports").upsert({ business_id: c.businessId, month: c.month }, { onConflict: "business_id,month", ignoreDuplicates: true });
  if (error) {
    console.error("[monthly-report] marquage :", error.message);
    return { ok: false, message: "Enregistrement impossible : migration 025 appliquée ?" };
  }
  refresh(c.businessId);
  return { ok: true, message: "Bilan marqué comme envoyé." };
}

export async function unmarkMonthlyReportSent(businessId: string, month: string): Promise<ActionResult> {
  await requireAdmin();
  const c = await check(businessId, month);
  if (!c.ok) return c;
  const { error } = await adminDb().from("monthly_reports").delete().eq("business_id", c.businessId).eq("month", c.month);
  if (error) {
    console.error("[monthly-report] annulation :", error.message);
    return { ok: false, message: "Annulation impossible." };
  }
  refresh(c.businessId);
  return { ok: true, message: "Envoi annulé." };
}
