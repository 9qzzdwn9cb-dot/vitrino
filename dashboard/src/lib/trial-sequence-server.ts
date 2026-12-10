import "server-only";

import { isStep, type Step } from "@/lib/trial-sequence";
import { adminDb } from "@/lib/supabase/admin";

/** Colonne `messages.sequence_step` absente (migration 016 non appliquée), selon les formes d'erreur PostgREST/Postgres. */
export function isMissingSequenceColumn(error: { code?: string; message: string }): boolean {
  return (
    error.code === "42703" ||
    error.code === "PGRST204" ||
    /sequence_step/i.test(error.message) && /does not exist|could not find|schema cache/i.test(error.message)
  );
}

export type SentSteps = { available: boolean; sent: Partial<Record<Step, string>> };

/** Étapes marquées envoyées depuis le début de l'essai en cours (date ISO). `available: false` si la migration 016 manque ou si la lecture échoue. */
export async function getSentSteps(businessId: string, sinceIso: string): Promise<SentSteps> {
  const { data, error } = await adminDb()
    .from("messages")
    .select("sequence_step, created_at")
    .eq("business_id", businessId)
    .eq("direction", "OUTBOUND")
    .not("sequence_step", "is", null)
    .gte("created_at", sinceIso) // un ancien essai ne compte pas
    .order("created_at")
    .limit(50);
  if (error) {
    if (!isMissingSequenceColumn(error)) console.error("[trial-sequence] lecture impossible :", error.message);
    return { available: false, sent: {} };
  }
  const sent: Partial<Record<Step, string>> = {};
  for (const row of data as { sequence_step: string | null; created_at: string }[]) {
    if (isStep(row.sequence_step)) sent[row.sequence_step] = row.created_at;
  }
  return { available: true, sent };
}
