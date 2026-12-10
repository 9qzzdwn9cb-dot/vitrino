import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

import { env } from "@/lib/env";
import { sessionCookieOptions } from "@/lib/supabase/cookie-options";

/**
 * Client Supabase lié à la session du visiteur (cookies), clé publishable.
 * Sert UNIQUEMENT à l'authentification : les tables sont fermées aux rôles
 * anon/authenticated (RLS + REVOKE), les données passent par adminDb().
 */
export async function createAuthClient() {
  const cookieStore = await cookies();
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, DASHBOARD_URL } = env();
  return createServerClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    cookieOptions: sessionCookieOptions(DASHBOARD_URL),
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, options);
        } catch {
          // Appelé depuis un Server Component (cookies en lecture seule) :
          // le proxy se charge de rafraîchir la session.
        }
      },
    },
  });
}
