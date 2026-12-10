"use server";

import { revalidatePath } from "next/cache";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import {
  formatRunNow,
  newTargetSchema,
  settingsSchema,
  targetIdSchema,
  targetPatchSchema,
} from "@/lib/autopilot";
import { requireAdmin } from "@/lib/auth";

const INVALID: ActionResult = { ok: false, message: "Requête invalide." };

/** Message relayé au fondateur : `detail` du backend pour les refus attendus, texte générique sinon. */
function failure(error: unknown, fallback: string): ActionResult {
  if (error instanceof ApiError && [400, 404, 409, 422, 429, 503].includes(error.status)) {
    return { ok: false, message: error.message };
  }
  console.error("[dashboard] Autopilote :", error);
  return { ok: false, message: fallback };
}

function done(message: string): ActionResult {
  revalidatePath("/equipe");
  return { ok: true, message };
}

export async function saveAutopilotSettings(input: unknown): Promise<ActionResult> {
  await requireAdmin();
  const parsed = settingsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? INVALID.message };
  try {
    await callApi("/autopilot/settings", { method: "PUT", body: parsed.data });
  } catch (error) {
    return failure(error, "Impossible d'enregistrer les réglages.");
  }
  return done("Réglages enregistrés.");
}

export async function addAutopilotTarget(input: unknown): Promise<ActionResult> {
  await requireAdmin();
  const parsed = newTargetSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? INVALID.message };
  try {
    await callApi("/autopilot/targets", { method: "POST", body: parsed.data });
  } catch (error) {
    return failure(error, "Impossible d'ajouter la cible.");
  }
  return done("Cible ajoutée.");
}

export async function updateAutopilotTarget(input: unknown): Promise<ActionResult> {
  await requireAdmin();
  const parsed = targetPatchSchema.safeParse(input);
  if (!parsed.success) return INVALID;
  const { id, ...patch } = parsed.data;
  try {
    await callApi(`/autopilot/targets/${id}`, { method: "PATCH", body: patch });
  } catch (error) {
    return failure(error, "Impossible de modifier la cible.");
  }
  return done("Cible mise à jour.");
}

export async function deleteAutopilotTarget(id: unknown): Promise<ActionResult> {
  await requireAdmin();
  const parsed = targetIdSchema.safeParse(id);
  if (!parsed.success) return INVALID;
  try {
    await callApi(`/autopilot/targets/${parsed.data}`, { method: "DELETE" });
  } catch (error) {
    return failure(error, "Impossible de supprimer la cible.");
  }
  return done("Cible supprimée.");
}

export async function runAutopilotNow(): Promise<ActionResult> {
  await requireAdmin();
  try {
    const r = await callApi<{ huntLaunched: boolean; huntPlaces: number; outreachLaunched: boolean; outreachRequested: number }>(
      "/autopilot/run-now",
      { method: "POST" },
    );
    if (typeof r?.huntLaunched !== "boolean" || typeof r.outreachLaunched !== "boolean") {
      return done("Lancement demandé.");
    }
    return done(formatRunNow({ ...r, huntPlaces: Number(r.huntPlaces) || 0, outreachRequested: Number(r.outreachRequested) || 0 }));
  } catch (error) {
    return failure(error, "Impossible de lancer l'Autopilote.");
  }
}
