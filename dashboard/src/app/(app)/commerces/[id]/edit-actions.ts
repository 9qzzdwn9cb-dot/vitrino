"use server";

/**
 * Modification d'un site par l'admin : demande en langage naturel -> proposition (Concierge) ->
 * application / rejet, retour arrière, ajout de photos. Tous les appels backend passent par ici
 * (le secret partagé ne quitte jamais le serveur).
 */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import type { EditProposal } from "@/lib/site-edits-types";
import { adminDb } from "@/lib/supabase/admin";

const uuid = z.uuid();
const MAX_BASE64 = 11_500_000; // ≈ 8,6 Mo d'image : très au-dessus de ~3 Mo attendus après redimensionnement
const SLOW = 60_000; // la proposition par le LLM peut prendre ~10 s

export type ProposeResult = { ok: true; message: string } | { ok: false; message: string };
export type ApplyResult = ActionResult;
export type PhotoResult = { ok: true; alt: string } | { ok: false; message: string };

const fail = (error: unknown, fallback: string) => ({
  ok: false as const,
  message: error instanceof ApiError ? error.message : fallback,
});

async function slugOf(businessId: string): Promise<string | null> {
  const { data } = await adminDb().from("businesses").select("slug").eq("id", businessId).maybeSingle();
  return (data?.slug as string | undefined) ?? null;
}

/** La proposition appartient bien à ce commerce (évite d'agir sur la tâche d'un autre via un id forgé). */
async function taskBelongs(taskId: string, businessId: string): Promise<boolean> {
  const { data } = await adminDb()
    .from("agent_tasks")
    .select("id")
    .eq("id", taskId)
    .eq("business_id", businessId)
    .eq("action_type", "EDIT_SITE")
    .maybeSingle();
  return data !== null;
}

const refresh = (businessId: string) => revalidatePath(`/commerces/${businessId}`);

export async function proposeEdit(businessId: string, request: string): Promise<ProposeResult> {
  const admin = await requireAdmin();
  const parsed = z.object({ businessId: uuid, request: z.string().trim().min(1).max(2000) }).safeParse({ businessId, request });
  if (!parsed.success) return { ok: false, message: "Demande vide ou trop longue (2000 caractères maximum)." };
  const slug = await slugOf(parsed.data.businessId);
  if (!slug) return { ok: false, message: "Commerce introuvable." };
  try {
    const { task } = await callApi<{ task: Pick<EditProposal, "id" | "summary"> }>(`/businesses/${encodeURIComponent(slug)}/edits`, {
      method: "POST",
      body: { request: parsed.data.request },
      admin: admin.email,
      timeoutMs: SLOW,
    });
    refresh(parsed.data.businessId);
    return { ok: true, message: task.summary || "Proposition prête : relisez-la ci-dessous." };
  } catch (error) {
    return fail(error, "Proposition impossible.");
  }
}

export async function applyEdit(businessId: string, taskId: string, overrides: Record<string, string>): Promise<ApplyResult> {
  const admin = await requireAdmin();
  const parsed = z
    .object({
      businessId: uuid,
      taskId: uuid,
      overrides: z.record(z.string().regex(/^\d{1,3}$/), z.string().max(2000)),
    })
    .safeParse({ businessId, taskId, overrides });
  if (!parsed.success) return { ok: false, message: "Valeurs invalides (2000 caractères maximum par champ)." };
  if (!(await taskBelongs(parsed.data.taskId, parsed.data.businessId))) return { ok: false, message: "Proposition introuvable." };
  try {
    await callApi(`/edits/${parsed.data.taskId}/apply`, {
      method: "POST",
      body: { overrides: parsed.data.overrides },
      admin: admin.email,
      timeoutMs: 30_000,
    });
  } catch (error) {
    return fail(error, "Application impossible.");
  }
  refresh(parsed.data.businessId);
  return { ok: true, message: "Modifications appliquées : le site est à jour." };
}

export async function rejectEdit(businessId: string, taskId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!uuid.safeParse(businessId).success || !uuid.safeParse(taskId).success) return { ok: false, message: "Requête invalide." };
  if (!(await taskBelongs(taskId, businessId))) return { ok: false, message: "Proposition introuvable." };
  try {
    await callApi(`/edits/${taskId}/reject`, { method: "POST", admin: admin.email });
  } catch (error) {
    return fail(error, "Rejet impossible.");
  }
  refresh(businessId);
  return { ok: true, message: "Proposition rejetée." };
}

export async function restoreVersion(businessId: string, versionId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  if (!uuid.safeParse(businessId).success || !uuid.safeParse(versionId).success) return { ok: false, message: "Requête invalide." };
  const slug = await slugOf(businessId);
  if (!slug) return { ok: false, message: "Commerce introuvable." };
  try {
    await callApi(`/businesses/${encodeURIComponent(slug)}/versions/${versionId}/restore`, {
      method: "POST",
      admin: admin.email,
      timeoutMs: 30_000,
    });
  } catch (error) {
    return fail(error, "Retour arrière impossible.");
  }
  refresh(businessId);
  return { ok: true, message: "Version restaurée : le site est revenu à cet état." };
}

export async function uploadPhoto(
  businessId: string,
  file: { filename: string; contentType: string; dataBase64: string },
): Promise<PhotoResult> {
  const admin = await requireAdmin();
  const parsed = z
    .object({
      businessId: uuid,
      filename: z.string().trim().min(1).max(200),
      contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
      dataBase64: z.string().min(1).max(MAX_BASE64).regex(/^[A-Za-z0-9+/]+={0,2}$/),
    })
    .safeParse({ businessId, ...file });
  if (!parsed.success) return { ok: false, message: "Fichier refusé (format JPEG/PNG/WebP ou taille trop grande)." };
  const slug = await slugOf(parsed.data.businessId);
  if (!slug) return { ok: false, message: "Commerce introuvable." };
  try {
    const { photo } = await callApi<{ photo: { alt: string } }>(`/businesses/${encodeURIComponent(slug)}/photos`, {
      method: "POST",
      body: { filename: parsed.data.filename, content_type: parsed.data.contentType, data_base64: parsed.data.dataBase64 },
      admin: admin.email,
      timeoutMs: SLOW,
    });
    refresh(parsed.data.businessId);
    return { ok: true, alt: photo.alt };
  } catch (error) {
    return fail(error, "Envoi impossible.");
  }
}
