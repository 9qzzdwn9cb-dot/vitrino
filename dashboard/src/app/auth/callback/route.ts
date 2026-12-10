import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";

import { isAllowedEmail } from "@/lib/auth";
import { env } from "@/lib/env";
import { createAuthClient } from "@/lib/supabase/server";

/**
 * Retour du lien magique. Deux formats possibles selon le modèle d'email Supabase :
 *  - ?code=…                 (PKCE, modèle par défaut)
 *  - ?token_hash=…&type=…    (modèle personnalisé)
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const origin = env().DASHBOARD_URL; // base fixe : pas de redirection dérivée des en-têtes
  const supabase = await createAuthClient();

  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;

  const { data, error } = code
    ? await supabase.auth.exchangeCodeForSession(code)
    : tokenHash && type
      ? await supabase.auth.verifyOtp({ token_hash: tokenHash, type })
      : { data: { user: null }, error: new Error("paramètres manquants") };

  if (error || !data.user) {
    return NextResponse.redirect(new URL("/login?error=link", origin));
  }
  if (!isAllowedEmail(data.user.email)) {
    await supabase.auth.signOut();
    return NextResponse.redirect(new URL("/login?error=forbidden", origin));
  }
  return NextResponse.redirect(new URL("/", origin));
}
