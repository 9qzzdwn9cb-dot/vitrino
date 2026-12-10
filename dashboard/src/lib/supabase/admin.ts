import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { env } from "@/lib/env";

let client: SupabaseClient | undefined;

/**
 * Client Supabase avec la clé secrète (contourne le RLS). Serveur uniquement :
 * `server-only` fait échouer la compilation si ce module est importé côté client.
 * Toujours appeler requireAdmin() avant de l'utiliser.
 */
export function adminDb(): SupabaseClient {
  const { SUPABASE_URL, SUPABASE_SECRET_KEY } = env();
  client ??= createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}
