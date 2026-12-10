"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { addSchema, parseCandidates, searchSchema, type PlaceCandidate } from "@/lib/add-business";
import { ApiError, callApi, type Job } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { adminDb } from "@/lib/supabase/admin";

export type SearchState = { ok: boolean; message: string; candidates: PlaceCandidate[] } | null;
export type AddState = { ok: false; message: string } | null;

function describe(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  console.error("[dashboard] ajout de commerce :", error);
  return "Erreur inattendue, voir les logs.";
}

/** Recherche explicite (un appel Apify) : jamais déclenchée à la frappe. */
export async function searchPlaces(_prev: SearchState, formData: FormData): Promise<SearchState> {
  const admin = await requireAdmin();
  const parsed = searchSchema.safeParse({ name: formData.get("name"), city: formData.get("city") });
  if (!parsed.success) return { ok: false, message: z.prettifyError(parsed.error), candidates: [] };
  try {
    const data = await callApi<unknown>("/places/search", { method: "POST", body: parsed.data, admin: admin.email, timeoutMs: 60_000 });
    const candidates = parseCandidates(data);
    return candidates.length === 0
      ? { ok: true, message: "Aucune fiche Google trouvée. Vérifiez l'orthographe du nom et de la ville.", candidates: [] }
      : { ok: true, message: "", candidates };
  } catch (error) {
    return { ok: false, message: describe(error), candidates: [] };
  }
}

export async function addBusiness(_prev: AddState, formData: FormData): Promise<AddState> {
  const admin = await requireAdmin();
  const rawContact = formData.get("contactRequestId");
  const contactRequestId = typeof rawContact === "string" && rawContact !== "" ? rawContact : null;
  // La provenance découle du message reçu, jamais d'un choix : « Il nous a contactés » exige un vrai message.
  const parsed = addSchema.safeParse({
    placeId: formData.get("placeId"),
    niche: formData.get("niche"),
    source: contactRequestId ? "INBOUND" : "MANUAL",
    contactRequestId,
  });
  if (!parsed.success) return { ok: false, message: z.prettifyError(parsed.error) };
  const body = parsed.data;

  if (body.contactRequestId) {
    // Jamais confiance au paramètre seul : le message doit exister (le backend le revérifie).
    const { data, error } = await adminDb().from("contact_requests").select("id").eq("id", body.contactRequestId).maybeSingle();
    if (error || !data) return { ok: false, message: "Message de contact introuvable." };
  }

  let jobId: string;
  try {
    // Contrat : JobOut directement (on tolère aussi { job }).
    const response = await callApi<Partial<Job> & { job?: Job }>("/businesses/manual", { method: "POST", body, admin: admin.email });
    jobId = String((response.job ?? response).id);
  } catch (error) {
    return { ok: false, message: describe(error) };
  }
  if (!z.uuid().safeParse(jobId).success) return { ok: false, message: "Réponse du backend invalide." };
  revalidatePath("/pipeline");
  redirect(`/commerces/ajouter?job=${jobId}`);
}
