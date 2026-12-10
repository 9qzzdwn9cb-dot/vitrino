"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { ApiError, callApi } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { canHaveMerchantLink, isSafeLinkUrl, type CreateLinkResult } from "@/lib/merchant-link";
import { adminDb } from "@/lib/supabase/admin";

const idSchema = z.uuid();

async function current(businessId: string) {
  const { data } = await adminDb().from("businesses").select("id, slug, status").eq("id", businessId).maybeSingle();
  return data as { id: string; slug: string; status: string } | null;
}

function failure(error: unknown, fallback: string): string {
  // Message du backend (409 « Lien réservé… », 404…) ; jamais l'URL ni le jeton (ils ne figurent dans aucune erreur).
  if (error instanceof ApiError && error.status !== 502 && error.status !== 503) return error.message;
  console.error("[dashboard] lien de gestion :", error instanceof Error ? error.name : "erreur inconnue");
  return fallback;
}

/** Crée un lien (révoque l'ancien). L'URL est renvoyée au composant seulement : jamais loguée ni stockée. */
export async function createMerchantLink(businessId: string): Promise<CreateLinkResult> {
  const admin = await requireAdmin();
  const input = idSchema.safeParse(businessId);
  if (!input.success) return { ok: false, message: "Requête invalide." };

  const business = await current(input.data);
  if (!business) return { ok: false, message: "Commerce introuvable." };
  if (!canHaveMerchantLink(business.status)) return { ok: false, message: "Lien réservé aux essais et clients." };

  try {
    const res = await callApi<{ url?: unknown; expiresAt?: unknown }>(`/businesses/${encodeURIComponent(business.slug)}/merchant-link`, {
      method: "POST",
      admin: admin.email,
    });
    if (!isSafeLinkUrl(res.url)) return { ok: false, message: "Réponse du serveur illisible : réessayez." };
    revalidatePath(`/commerces/${business.id}`);
    return { ok: true, message: "Lien créé.", url: res.url, expiresAt: typeof res.expiresAt === "string" ? res.expiresAt : null };
  } catch (error) {
    return { ok: false, message: failure(error, "Échec de la création du lien.") };
  }
}

export async function revokeMerchantLink(businessId: string): Promise<ActionResult> {
  const admin = await requireAdmin();
  const input = idSchema.safeParse(businessId);
  if (!input.success) return { ok: false, message: "Requête invalide." };

  const business = await current(input.data);
  if (!business) return { ok: false, message: "Commerce introuvable." };

  try {
    await callApi<{ ok: boolean }>(`/businesses/${encodeURIComponent(business.slug)}/merchant-link`, { method: "DELETE", admin: admin.email });
    revalidatePath(`/commerces/${business.id}`);
    return { ok: true, message: "Lien révoqué : il ne fonctionne plus." };
  } catch (error) {
    return { ok: false, message: failure(error, "Échec de la révocation du lien.") };
  }
}
