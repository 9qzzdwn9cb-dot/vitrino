import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { prepareDncDigests, type DncCandidate, type DncDigestTable } from "@/lib/dnc";

/**
 * Empreintes des clés des commerces candidats (RPC `dnc_digests`, clé secrète serveur).
 * Lève une erreur si la RPC est indisponible (ou absente : migration 020 non appliquée) : l'appelant échoue fermé.
 */
export function loadDncDigests(db: SupabaseClient, candidates: DncCandidate[]): Promise<DncDigestTable> {
  return prepareDncDigests(async (args) => {
    const { data, error } = await db.rpc("dnc_digests", args);
    return { data, error: error ? { message: error.message } : null };
  }, candidates);
}
