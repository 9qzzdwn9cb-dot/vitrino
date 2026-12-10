"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { ApiError, callApi, type Job } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { adminDb } from "@/lib/supabase/admin";
import { huntSchema } from "@/lib/validation";

export type MissionState = { ok: boolean; message: string } | null;


function failure(error: unknown): MissionState {
  if (error instanceof ApiError) return { ok: false, message: error.message };
  console.error("[dashboard] mission :", error);
  return { ok: false, message: "Erreur inattendue, voir les logs." };
}

export async function startHunt(_prev: MissionState, formData: FormData): Promise<MissionState> {
  const admin = await requireAdmin();
  const parsed = huntSchema.safeParse({
    niche: formData.get("niche"),
    city: formData.get("city"),
    max_places: formData.get("max_places"),
    generate: formData.get("generate") === "on",
  });
  if (!parsed.success) return { ok: false, message: z.prettifyError(parsed.error) };

  try {
    await callApi<{ job: Job }>("/missions/hunt", { method: "POST", body: parsed.data, admin: admin.email });
  } catch (error) {
    return failure(error);
  }
  revalidatePath("/missions");
  return { ok: true, message: `Mission lancée : ${parsed.data.niche} à ${parsed.data.city}.` };
}

export async function startGenerate(businessId: string, force = false): Promise<MissionState> {
  const admin = await requireAdmin();
  if (!z.uuid().safeParse(businessId).success || typeof force !== "boolean") return { ok: false, message: "Requête invalide." };

  const { data: business } = await adminDb().from("businesses").select("slug, status").eq("id", businessId).maybeSingle();
  if (!business) return { ok: false, message: "Commerce introuvable." };
  if (!["SCRAPED", "GENERATED"].includes(business.status)) {
    return { ok: false, message: "La génération automatique est réservée aux prospects (Trouvés / À valider)." };
  }

  try {
    await callApi<{ job: Job }>(`/businesses/${encodeURIComponent(business.slug)}/generate${force ? "?force=true" : ""}`, { method: "POST", admin: admin.email });
  } catch (error) {
    return failure(error);
  }
  revalidatePath("/missions");
  return { ok: true, message: "Génération lancée (environ 10 secondes). Rechargez la page ensuite." };
}
