"use server";

/**
 * Demandes de devis d'un commerce.
 *  - setQuoteStatus : met à jour la table quote_requests (clé secrète côté serveur du QG).
 *  - saveQuoteModule : comme la FAQ, le QG n'écrit JAMAIS site_config ; le backend valide, versionne
 *    et revalide le site public : PUT /businesses/{slug}/quote-request.
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { getSiteLayout } from "@/lib/layout-server";
import { QUOTE_SERVICE_MAX_LENGTH, QUOTE_SERVICES_MAX, QUOTE_STATUSES } from "@/lib/quote-constants";
import { parseNotifyEmail } from "@/lib/quote-notify";
import { adminDb } from "@/lib/supabase/admin";

const idSchema = z.uuid();
const statusSchema = z.enum(QUOTE_STATUSES);
const moduleSchema = z.object({
  enabled: z.boolean(),
  services: z
    .array(
      z
        .string()
        .trim()
        .min(1)
        .max(QUOTE_SERVICE_MAX_LENGTH)
        .refine((v) => !/[\u0000-\u001f\u007f-\u009f]/.test(v), "Caractères de contrôle interdits dans une prestation."),
    )
    .max(QUOTE_SERVICES_MAX)
    .refine((list) => new Set(list).size === list.length, "Prestations en double."),
});

type WriteResponse = { ok: boolean; versionId?: string; revalidated?: boolean };

export async function setQuoteStatus(businessId: string, quoteId: string, status: string): Promise<ActionResult> {
  await requireAdmin();
  const business = idSchema.safeParse(businessId);
  const quote = idSchema.safeParse(quoteId);
  const next = statusSchema.safeParse(status);
  if (!business.success || !quote.success || !next.success) return { ok: false, message: "Requête invalide." };

  const { data, error } = await adminDb()
    .from("quote_requests")
    .update({ status: next.data, handled_at: next.data === "NEW" ? null : new Date().toISOString() })
    .eq("id", quote.data)
    .eq("business_id", business.data)
    .select("id");
  if (error) {
    console.error("[quotes] changement de statut :", error.message);
    return { ok: false, message: "Mise à jour impossible." };
  }
  if (!data || data.length === 0) return { ok: false, message: "Demande introuvable." };

  revalidatePath(`/commerces/${business.data}`);
  revalidatePath("/");
  return { ok: true, message: "Statut mis à jour." };
}

export async function saveQuoteModule(businessId: string, input: unknown): Promise<ActionResult> {
  const admin = await requireAdmin();
  const id = idSchema.safeParse(businessId);
  const parsed = moduleSchema.safeParse(input);
  if (!id.success || !parsed.success) {
    return { ok: false, message: `Réglages invalides : ${QUOTE_SERVICES_MAX} prestations au plus, de 1 à ${QUOTE_SERVICE_MAX_LENGTH} caractères, sans doublon.` };
  }

  const info = await getSiteLayout(id.data);
  if (!info) return { ok: false, message: "Site introuvable ou pas encore généré." };
  if (!info.layout) return { ok: false, message: "Passez d'abord le site en v2." };

  try {
    const result = await callApi<WriteResponse>(`/businesses/${encodeURIComponent(info.slug)}/quote-request`, {
      method: "PUT",
      body: { enabled: parsed.data.enabled, services: parsed.data.services },
      admin: admin.email,
      timeoutMs: 30_000,
    });
    revalidatePath(`/commerces/${id.data}`);
    const what = parsed.data.enabled ? "Demande de devis enregistrée" : "Demande de devis retirée du site";
    return {
      ok: true,
      message:
        result.revalidated === false
          ? `${what}, mais le site public peut mettre quelques instants à se mettre à jour.`
          : `${what} : le site est à jour.`,
    };
  } catch (error) {
    return { ok: false, message: error instanceof ApiError ? error.message : "Enregistrement impossible." };
  }
}

/** Adresse de réception des devis (donnée par le commerçant). Vide = effacer. Jamais journalisée. */
export async function saveQuoteNotifyEmail(businessId: string, email: string): Promise<ActionResult> {
  await requireAdmin();
  const id = idSchema.safeParse(businessId);
  const parsed = parseNotifyEmail(email);
  if (!id.success || !parsed.ok) return { ok: false, message: "Adresse e-mail invalide (254 caractères au plus)." };

  const { data, error } = await adminDb().from("businesses").update({ quote_notify_email: parsed.email }).eq("id", id.data).select("id");
  if (error) {
    if (error.code === "42703" || error.code === "PGRST204") return { ok: false, message: "Appliquez d'abord la migration 031." };
    console.error("[quotes] adresse de réception :", error.code ?? "erreur");
    return { ok: false, message: "Enregistrement impossible." };
  }
  if (!data || data.length === 0) return { ok: false, message: "Commerce introuvable." };

  revalidatePath(`/commerces/${id.data}`);
  return { ok: true, message: parsed.email ? "Adresse de réception enregistrée." : "Adresse effacée : plus d'envoi au commerçant." };
}
