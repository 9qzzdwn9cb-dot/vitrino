import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { sessionCookieOptions } from "@/lib/supabase/cookie-options";

const PUBLIC_PATHS = ["/login", "/auth/"];
// Ressources d'installation (PWA) et service worker (script statique), sans aucune donnée : chemins exacts uniquement.
const PUBLIC_EXACT_PATHS = new Set(["/manifest.webmanifest", "/apple-icon", "/icon/192", "/icon/512", "/sw.js"]);
// Santé : répond avant tout appel Supabase (le contrôle de déploiement ne dépend pas de la base).
const HEALTH_PATH = "/api/sante";

/**
 * 1. Rafraîchit la session Supabase (cookies) à chaque requête.
 * 2. Redirige vers /login toute page protégée sans session (contrôle optimiste ;
 *    la vérification qui fait foi est requireAdmin(), dans chaque page/action).
 */
export async function proxy(request: NextRequest) {
  if (request.nextUrl.pathname === HEALTH_PATH) return NextResponse.next();
  let response = NextResponse.next({ request });

  const supabase = createServerClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, {
    cookieOptions: sessionCookieOptions(process.env.DASHBOARD_URL),
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
      },
    },
  });

  const { data } = await supabase.auth.getUser();
  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_EXACT_PATHS.has(pathname) || PUBLIC_PATHS.some((path) => pathname.startsWith(path));

  if (!data.user && !isPublic) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|.*\\.(?:png|jpe?g|gif|svg|webp|ico)$).*)"],
};
