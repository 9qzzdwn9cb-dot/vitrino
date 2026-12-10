import "server-only";

import { redirect } from "next/navigation";
import { cache } from "react";

import { env } from "@/lib/env";
import { createAuthClient } from "@/lib/supabase/server";

export type Admin = { id: string; email: string };

export function isAllowedEmail(email: string | null | undefined): boolean {
  return !!email && env().DASHBOARD_ADMIN_EMAILS.includes(email.trim().toLowerCase());
}

/**
 * Data Access Layer : seule source de vérité sur « qui est connecté ».
 * getUser() valide le jeton auprès de Supabase (pas seulement le cookie).
 * Mis en cache pour la durée d'une requête (React cache).
 */
export const getAdmin = cache(async (): Promise<Admin | null> => {
  const supabase = await createAuthClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user?.email || !isAllowedEmail(data.user.email)) return null;
  return { id: data.user.id, email: data.user.email };
});

/** À appeler en tête de chaque page protégée et de chaque Server Action. */
export async function requireAdmin(): Promise<Admin> {
  const admin = await getAdmin();
  if (!admin) redirect("/login");
  return admin;
}
