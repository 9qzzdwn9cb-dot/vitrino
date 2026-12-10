"use server";

/** Délais promis aux clients : le QG n'écrit jamais en base, tout passe par l'API (échéance calculée par le backend). */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi, callApiText } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { createInputSchema, parisLocalToIso, receivedAtError, type CreateInput } from "@/lib/commitments";

const idSchema = z.uuid();

function refresh(businessId: string | null): void {
  if (businessId) revalidatePath(`/commerces/${businessId}`);
  revalidatePath("/");
  revalidatePath("/obligations");
}

function failure(error: unknown, fallback: string): ActionResult {
  return { ok: false, message: error instanceof ApiError ? error.message : fallback };
}

export async function createCommitment(input: CreateInput): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = createInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Demande invalide : vérifiez le type, la date de réception et la note (500 caractères au plus)." };
  const { businessId, kind, receivedAtLocal, note, messageId } = parsed.data;

  // Saisie en heure de Paris, envoyée en UTC.
  const receivedAt = parisLocalToIso(receivedAtLocal);
  if (!receivedAt) return { ok: false, message: "Date de réception invalide (heure inexistante au changement d’heure ?)." };
  const dateError = receivedAtError(receivedAt, new Date());
  if (dateError) return { ok: false, message: dateError };

  try {
    await callApi<unknown>("/commitments", {
      method: "POST",
      body: { businessId, kind, receivedAt, ...(note ? { note } : {}), ...(messageId ? { messageId } : {}) },
      admin: admin.email,
    });
    refresh(businessId);
    return { ok: true, message: "Délai enregistré." };
  } catch (error) {
    return failure(error, "Enregistrement impossible.");
  }
}

export async function markCommitmentDone(id: string, businessId: string | null): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!idSchema.safeParse(id).success || (businessId !== null && !idSchema.safeParse(businessId).success)) {
    return { ok: false, message: "Requête invalide." };
  }
  try {
    await callApi<unknown>(`/commitments/${id}/done`, { method: "POST", admin: admin.email });
    refresh(businessId);
    return { ok: true, message: "Délai marqué comme fait." };
  } catch (error) {
    return failure(error, "Enregistrement impossible.");
  }
}

export async function deleteCommitment(id: string, businessId: string | null): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!idSchema.safeParse(id).success || (businessId !== null && !idSchema.safeParse(businessId).success)) {
    return { ok: false, message: "Requête invalide." };
  }
  try {
    // Réponse 204 sans corps : lecture en texte.
    await callApiText(`/commitments/${id}`, { method: "DELETE", admin: admin.email });
    refresh(businessId);
    return { ok: true, message: "Demande annulée." };
  } catch (error) {
    return failure(error, "Annulation impossible (plus de 24 h ou déjà faite).");
  }
}
