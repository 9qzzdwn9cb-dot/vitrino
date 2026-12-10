"use server";

/** Messages de contact de l'agence : « Traité » et « Spam » (table contact_requests, clé secrète côté serveur du QG). */

import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionResult } from "@/app/(app)/actions";
import { requireAdmin } from "@/lib/auth";
import { adminDb } from "@/lib/supabase/admin";

const idSchema = z.uuid();
const statusSchema = z.enum(["HANDLED", "SPAM"]);

export async function setContactStatus(contactId: string, status: string): Promise<ActionResult> {
  await requireAdmin();
  const id = idSchema.safeParse(contactId);
  const next = statusSchema.safeParse(status);
  if (!id.success || !next.success) return { ok: false, message: "Requête invalide." };

  const { data, error } = await adminDb()
    .from("contact_requests")
    .update({ status: next.data, handled_at: new Date().toISOString() })
    .eq("id", id.data)
    .select("id");
  if (error) {
    console.error("[contacts] changement de statut :", error.message);
    return { ok: false, message: "Mise à jour impossible." };
  }
  if (!data || data.length === 0) return { ok: false, message: "Message introuvable." };

  revalidatePath("/contacts");
  revalidatePath("/");
  return { ok: true, message: next.data === "HANDLED" ? "Marqué comme traité." : "Marqué comme spam." };
}
