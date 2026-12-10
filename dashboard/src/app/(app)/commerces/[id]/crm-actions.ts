"use server";

/** CRM d'un commerce : contact, journal, relances, mémoire client. Toutes les écritures sont filtrées par business_id. */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { requireAdmin } from "@/lib/auth";
import { CRM_EVENT_KINDS, FACT_CATEGORIES, LIMITS } from "@/lib/crm";
import { adminDb } from "@/lib/supabase/admin";
import { STEPS } from "@/lib/trial-sequence";
import { isMissingSequenceColumn } from "@/lib/trial-sequence-server";

const uuid = z.uuid();
const INVALID: ActionResult = { ok: false, message: "Requête invalide." };

function refresh(businessId: string): void {
  revalidatePath(`/commerces/${businessId}`);
  revalidatePath("/");
  revalidatePath("/commerces");
}

const failDb = (error: { message: string }, fallback: string): ActionResult => {
  console.error("[crm-actions]", error.message);
  return { ok: false, message: `${fallback} (la migration 009 est-elle appliquée ?)` };
};

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v));

const tag = z.string().min(1).max(LIMITS.tag).regex(/^[a-z0-9à-ÿ -]+$/);

export async function updateContact(
  businessId: string,
  input: { contactName: string; bestTime: string; tags: string[] },
): Promise<ActionResult> {
  await requireAdmin();
  const tags = Array.isArray(input?.tags) ? [...new Set(input.tags.map((t) => String(t).trim().toLowerCase()))].filter(Boolean) : null;
  const parsed = z
    .object({
      businessId: uuid,
      contactName: optionalText(LIMITS.contactName),
      bestTime: optionalText(LIMITS.bestTime),
      tags: z.array(tag).max(LIMITS.tags),
    })
    .strict()
    .safeParse({ businessId, contactName: input?.contactName ?? "", bestTime: input?.bestTime ?? "", tags });
  if (!parsed.success) {
    return { ok: false, message: `Contact invalide : 10 étiquettes maximum, 30 caractères chacun (lettres, chiffres, espaces, tirets).` };
  }
  const { error } = await adminDb()
    .from("businesses")
    .update({ contact_name: parsed.data.contactName, best_time: parsed.data.bestTime, tags: parsed.data.tags })
    .eq("id", parsed.data.businessId);
  if (error) return failDb(error, "Enregistrement impossible.");
  refresh(businessId);
  return { ok: true, message: "Contact enregistré." };
}

export async function addEvent(
  businessId: string,
  input: { kind: string; content: string; occurredAt?: string },
): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = z
    .object({
      businessId: uuid,
      kind: z.enum(CRM_EVENT_KINDS),
      content: z.string().trim().min(1).max(LIMITS.event),
      occurredAt: z.iso.datetime({ offset: true }).optional(),
    })
    .strict()
    .safeParse({ businessId, kind: input?.kind, content: input?.content, occurredAt: input?.occurredAt || undefined });
  if (!parsed.success) return { ok: false, message: `Note vide, type inconnu, date invalide ou texte trop long (${LIMITS.event} caractères maximum).` };
  const when = parsed.data.occurredAt ? new Date(parsed.data.occurredAt) : new Date();
  if (when.getTime() > Date.now() + 60_000) return { ok: false, message: "La date ne peut pas être dans le futur." };
  const { error } = await adminDb().from("crm_events").insert({
    business_id: parsed.data.businessId,
    kind: parsed.data.kind,
    content: parsed.data.content,
    occurred_at: when.toISOString(),
    created_by: admin.email,
  });
  if (error) return failDb(error, "Ajout impossible.");
  refresh(businessId);
  return { ok: true, message: "Ajouté au journal." };
}

export async function deleteEvent(businessId: string, eventId: string): Promise<ActionResult> {
  await requireAdmin();
  if (!uuid.safeParse(businessId).success || !uuid.safeParse(eventId).success) return INVALID;
  const { error } = await adminDb().from("crm_events").delete().eq("id", eventId).eq("business_id", businessId);
  if (error) return failDb(error, "Suppression impossible.");
  refresh(businessId);
  return { ok: true, message: "Note supprimée." };
}

export async function addFollowUp(businessId: string, input: { dueAt: string; note: string }): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = z
    .object({ businessId: uuid, dueAt: z.iso.datetime({ offset: true }), note: z.string().trim().min(1).max(LIMITS.followUp) })
    .strict()
    .safeParse({ businessId, dueAt: input?.dueAt, note: input?.note });
  if (!parsed.success) return { ok: false, message: `Date invalide ou note vide / trop longue (${LIMITS.followUp} caractères maximum).` };
  const { error } = await adminDb().from("follow_ups").insert({
    business_id: parsed.data.businessId,
    due_at: new Date(parsed.data.dueAt).toISOString(),
    note: parsed.data.note,
    created_by: admin.email,
  });
  if (error) return failDb(error, "Ajout impossible.");
  refresh(businessId);
  return { ok: true, message: "Relance ajoutée." };
}

export async function completeFollowUp(businessId: string, id: string): Promise<ActionResult> {
  await requireAdmin();
  if (!uuid.safeParse(businessId).success || !uuid.safeParse(id).success) return INVALID;
  const { data, error } = await adminDb()
    .from("follow_ups")
    .update({ done_at: new Date().toISOString() })
    .eq("id", id)
    .eq("business_id", businessId)
    .is("done_at", null)
    .select("id");
  if (error) return failDb(error, "Mise à jour impossible.");
  if (!data?.length) return { ok: false, message: "Relance introuvable ou déjà faite." };
  refresh(businessId);
  return { ok: true, message: "Relance marquée comme faite." };
}

export async function deleteFollowUp(businessId: string, id: string): Promise<ActionResult> {
  await requireAdmin();
  if (!uuid.safeParse(businessId).success || !uuid.safeParse(id).success) return INVALID;
  const { error } = await adminDb().from("follow_ups").delete().eq("id", id).eq("business_id", businessId);
  if (error) return failDb(error, "Suppression impossible.");
  refresh(businessId);
  return { ok: true, message: "Relance supprimée." };
}

export async function addFact(businessId: string, input: { fact: string; category: string }): Promise<ActionResult> {
  const admin = await requireAdmin();
  const parsed = z
    .object({ businessId: uuid, fact: z.string().trim().min(1).max(LIMITS.fact), category: z.enum(FACT_CATEGORIES) })
    .strict()
    .safeParse({ businessId, fact: input?.fact, category: input?.category });
  if (!parsed.success) return { ok: false, message: `Fait vide, catégorie inconnue ou trop long (${LIMITS.fact} caractères maximum).` };
  const { error } = await adminDb().from("client_facts").insert({
    business_id: parsed.data.businessId,
    fact: parsed.data.fact,
    category: parsed.data.category,
    source: "ADMIN",
    status: "ACTIVE",
    created_by: admin.email,
  });
  if (error) return failDb(error, "Ajout impossible.");
  refresh(businessId);
  return { ok: true, message: "Fait ajouté à la mémoire." };
}

export async function archiveFact(businessId: string, id: string): Promise<ActionResult> {
  await requireAdmin();
  if (!uuid.safeParse(businessId).success || !uuid.safeParse(id).success) return INVALID;
  const { data, error } = await adminDb()
    .from("client_facts")
    .update({ status: "ARCHIVED" })
    .eq("id", id)
    .eq("business_id", businessId)
    .select("id");
  if (error) return failDb(error, "Archivage impossible.");
  if (!data?.length) return { ok: false, message: "Fait introuvable." };
  refresh(businessId);
  return { ok: true, message: "Fait archivé." };
}

export async function approveFact(businessId: string, id: string): Promise<ActionResult> {
  await requireAdmin();
  if (!uuid.safeParse(businessId).success || !uuid.safeParse(id).success) return INVALID;
  const { data, error } = await adminDb()
    .from("client_facts")
    .update({ status: "ACTIVE" })
    .eq("id", id)
    .eq("business_id", businessId)
    .eq("status", "PROPOSED")
    .select("id");
  if (error) return failDb(error, "Validation impossible.");
  if (!data?.length) return { ok: false, message: "Fait introuvable ou déjà validé." };
  refresh(businessId);
  return { ok: true, message: "Fait validé : le Concierge le lira." };
}

/** Séquence d'essai : enregistre qu'un extrait WhatsApp a été envoyé (par le fondateur, depuis son téléphone). */
export async function markTrialStepSent(businessId: string, step: string, content: string): Promise<ActionResult> {
  await requireAdmin();
  const parsed = z
    .object({ businessId: uuid, step: z.enum(STEPS), content: z.string().trim().min(1).max(4000) })
    .strict()
    .safeParse({ businessId, step, content });
  if (!parsed.success) return { ok: false, message: "Étape inconnue ou texte vide / trop long (4000 caractères maximum)." };

  const db = adminDb();
  const { data: business, error: readError } = await db
    .from("businesses")
    .select("status, status_changed_at")
    .eq("id", parsed.data.businessId)
    .maybeSingle();
  if (readError || !business) return { ok: false, message: "Commerce introuvable." };
  if (business.status !== "TRIAL" || !business.status_changed_at) return { ok: false, message: "Ce commerce n'est pas en essai." };

  // Doublon refusé pour l'essai en cours seulement (un nouvel essai repart de J0).
  const { data: already, error: dupError } = await db
    .from("messages")
    .select("id")
    .eq("business_id", parsed.data.businessId)
    .eq("sequence_step", parsed.data.step)
    .gte("created_at", business.status_changed_at)
    .limit(1);
  if (dupError) {
    if (isMissingSequenceColumn(dupError)) return { ok: false, message: "Migration 016 non appliquée : suivi des envois indisponible." };
    console.error("[crm-actions] markTrialStepSent :", dupError.message);
    return { ok: false, message: "Enregistrement impossible, réessayez." };
  }
  if (already && already.length > 0) return { ok: false, message: "Étape déjà marquée envoyée." };

  const { error } = await db.from("messages").insert({
    business_id: parsed.data.businessId,
    direction: "OUTBOUND",
    channel: "WHATSAPP",
    content: parsed.data.content,
    sequence_step: parsed.data.step,
  });
  if (error) {
    if (isMissingSequenceColumn(error)) return { ok: false, message: "Migration 016 non appliquée : suivi des envois indisponible." };
    console.error("[crm-actions] markTrialStepSent :", error.message);
    return { ok: false, message: "Enregistrement impossible, réessayez." };
  }
  refresh(parsed.data.businessId);
  return { ok: true, message: `Étape ${parsed.data.step} marquée envoyée.` };
}
