"use server";

/** Résumé IA d'un appel : le backend propose, rien n'est écrit sans validation (étape 74). */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { followUpDateError, followUpDueAt, MAX_FACTS_PER_SAVE, NOTES_MAX, NOTES_MIN, parseCallSummary, saveReport, type CallSummaryResponse, type SaveParts } from "@/lib/call-summary";
import { FACT_CATEGORIES, LIMITS } from "@/lib/crm";
import { adminDb } from "@/lib/supabase/admin";

export type ProposeResult = { ok: true; summary: CallSummaryResponse } | { ok: false; message: string };
export type SaveResult = { ok: boolean; message: string; parts: SaveParts | null };

const uuid = z.uuid();
const notesSchema = z.string().trim().min(NOTES_MIN).max(NOTES_MAX);

function refresh(businessId: string): void {
  revalidatePath(`/commerces/${businessId}`);
  revalidatePath("/");
  revalidatePath("/commerces");
}

/** Message clair pour une erreur du backend (jamais de plantage). */
function apiMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "Résumé indisponible, réessayez.";
  if (/budget/i.test(error.message)) return error.message;
  switch (error.status) {
    case 404:
      return "Commerce introuvable.";
    case 409:
      return error.message;
    case 429:
      return "Patientez quelques secondes.";
    case 502:
      return error.message.startsWith("Le backend") ? error.message : "Résumé indisponible, réessayez.";
    case 503:
      return error.message;
    default:
      return "Résumé indisponible, réessayez.";
  }
}

export async function proposeCallSummary(businessId: string, notes: string): Promise<ProposeResult> {
  await requireAdmin();
  const input = z.object({ businessId: uuid, notes: notesSchema }).safeParse({ businessId, notes });
  if (!input.success) return { ok: false, message: `Notes invalides : entre ${NOTES_MIN} et ${NOTES_MAX} caractères.` };

  const { data, error } = await adminDb().from("businesses").select("slug, status").eq("id", input.data.businessId).maybeSingle();
  if (error) return { ok: false, message: "Lecture impossible : réessayez dans un instant." };
  if (!data) return { ok: false, message: "Commerce introuvable." };
  if (data.status === "DISCARDED") return { ok: false, message: "Ce commerce est écarté : pas de résumé d'appel." };

  let raw: unknown;
  try {
    // L'IA peut prendre quelques secondes : délai large, jamais de nouvel essai automatique (coût).
    raw = await callApi<unknown>(`/businesses/${encodeURIComponent(String(data.slug))}/call-summary`, {
      method: "POST",
      body: { notes: input.data.notes },
      timeoutMs: 60_000,
    });
  } catch (e) {
    console.error("[call-summary] backend :", e instanceof Error ? e.message : e);
    return { ok: false, message: apiMessage(e) };
  }
  const summary = parseCallSummary(raw);
  if (!summary) {
    console.error("[call-summary] réponse inattendue du backend");
    return { ok: false, message: "Réponse inattendue du backend : réessayez." };
  }
  return { ok: true, summary };
}

const saveSchema = z
  .object({
    businessId: uuid,
    journal: z.string().trim().min(1).max(LIMITS.event).nullable(),
    facts: z.array(z.object({ category: z.enum(FACT_CATEGORIES), fact: z.string().trim().min(1).max(LIMITS.fact) }).strict()).max(MAX_FACTS_PER_SAVE),
    followUp: z.object({ date: z.string(), note: z.string().trim().min(1).max(LIMITS.followUp) }).strict().nullable(),
  })
  .strict();

export type SaveInput = {
  journal: string | null;
  facts: { category: string; fact: string }[];
  followUp: { date: string; note: string } | null;
};

export async function saveCallSummary(businessId: string, input: SaveInput): Promise<SaveResult> {
  const admin = await requireAdmin();
  const parsed = saveSchema.safeParse({ businessId, journal: input?.journal ?? null, facts: input?.facts ?? [], followUp: input?.followUp ?? null });
  if (!parsed.success) {
    return { ok: false, message: `Sélection invalide : journal ${LIMITS.event} caractères, fait ${LIMITS.fact}, relance ${LIMITS.followUp} au maximum, aucun champ vide.`, parts: null };
  }
  const { journal, facts, followUp } = parsed.data;
  if (!journal && facts.length === 0 && !followUp) return { ok: false, message: "Rien à enregistrer : cochez au moins un élément.", parts: null };

  let dueAt: string | null = null;
  if (followUp) {
    const dateError = followUpDateError(followUp.date, new Date());
    if (dateError) return { ok: false, message: dateError, parts: null };
    dueAt = followUpDueAt(followUp.date);
    if (!dueAt) return { ok: false, message: "Date de relance invalide.", parts: null };
  }

  const db = adminDb();
  const { data: business, error: readError } = await db.from("businesses").select("status").eq("id", parsed.data.businessId).maybeSingle();
  if (readError) return { ok: false, message: "Lecture impossible : réessayez dans un instant.", parts: null };
  if (!business) return { ok: false, message: "Commerce introuvable.", parts: null };
  if (business.status === "DISCARDED") return { ok: false, message: "Ce commerce est écarté.", parts: null };

  const parts: SaveParts = { journal: "skipped", facts: facts.map(() => "skipped" as const), followUp: "skipped" };

  if (journal) {
    // Même écriture que addEvent (type « Appel ») : un appel de notre part clôture une réponse en attente.
    const { error } = await db.from("crm_events").insert({ business_id: parsed.data.businessId, kind: "CALL", content: journal, occurred_at: new Date().toISOString(), created_by: admin.email });
    if (error) console.error("[call-summary] journal :", error.message);
    parts.journal = error ? "failed" : "ok";
  }
  for (const [i, f] of facts.entries()) {
    const { error } = await db.from("client_facts").insert({ business_id: parsed.data.businessId, fact: f.fact, category: f.category, source: "ADMIN", status: "ACTIVE", created_by: admin.email });
    if (error) console.error("[call-summary] fait :", error.message);
    parts.facts[i] = error ? "failed" : "ok";
  }
  if (followUp && dueAt) {
    const { error } = await db.from("follow_ups").insert({ business_id: parsed.data.businessId, due_at: dueAt, note: followUp.note, created_by: admin.email });
    if (error) console.error("[call-summary] relance :", error.message);
    parts.followUp = error ? "failed" : "ok";
  }

  refresh(parsed.data.businessId);
  return { ...saveReport(parts), parts };
}
