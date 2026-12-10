"use server";

/** Calendrier des obligations : le QG n'écrit jamais en base, tout passe par l'API (validation côté backend). */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { parseEuroAmount, parseObligationsView, periodicitySchema } from "@/lib/obligations";

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optionalDate = z.union([dateSchema, z.literal("")]).transform((v) => (v === "" ? null : v));

const settingsSchema = z.object({
  companyCreatedOn: optionalDate,
  urssafPeriodicity: periodicitySchema,
  domainRenewalOn: optionalDate,
});

const keySchema = z.object({ kind: z.string().regex(/^[a-z_]{1,40}$/), period: z.string().regex(/^[0-9A-Za-z-]{1,20}$/) });
const doneSchema = keySchema.extend({ doneOn: dateSchema, amount: z.string().max(30).optional() });

function refresh() {
  revalidatePath("/obligations");
  revalidatePath("/");
}

function failure(error: unknown, fallback: string): ActionResult {
  return { ok: false, message: error instanceof ApiError ? error.message : fallback };
}

export async function saveObligationSettings(input: {
  companyCreatedOn: string;
  urssafPeriodicity: string;
  domainRenewalOn: string;
}): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Réglages invalides : dates au format AAAA-MM-JJ." };
  try {
    const view = parseObligationsView(
      await callApi<unknown>("/obligations/settings", { method: "PUT", body: parsed.data, admin: admin.email }),
    );
    refresh();
    return { ok: true, message: view ? "Réglages enregistrés." : "Réglages enregistrés (réponse inattendue du backend)." };
  } catch (error) {
    return failure(error, "Enregistrement impossible.");
  }
}

export async function markObligationDone(input: {
  kind: string;
  period: string;
  doneOn: string;
  amount?: string;
}): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = doneSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Échéance ou date invalide." };

  let amountCents: number | null = null;
  if (parsed.data.kind === "urssaf") {
    amountCents = parseEuroAmount(parsed.data.amount ?? "");
    if (amountCents === null) return { ok: false, message: "Indiquez le chiffre d’affaires déclaré en euros (0 à 1 000 000 €)." };
  }
  try {
    await callApi<unknown>("/obligations/done", {
      method: "POST",
      body: { kind: parsed.data.kind, period: parsed.data.period, doneOn: parsed.data.doneOn, amountCents },
      admin: admin.email,
    });
    refresh();
    return { ok: true, message: "Échéance marquée comme faite." };
  } catch (error) {
    return failure(error, "Enregistrement impossible.");
  }
}

export async function undoObligationDone(input: { kind: string; period: string }): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = keySchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Échéance invalide." };
  try {
    await callApi<unknown>(
      `/obligations/done?kind=${encodeURIComponent(parsed.data.kind)}&period=${encodeURIComponent(parsed.data.period)}`,
      { method: "DELETE", admin: admin.email },
    );
    refresh();
    return { ok: true, message: "« Fait » annulé." };
  } catch (error) {
    return failure(error, "Annulation impossible.");
  }
}
