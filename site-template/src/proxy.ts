import { NextResponse, type NextRequest } from "next/server";

import { normalizeHost, parseSiteKey, ROOT_KEY, siteKeyFromHost } from "@/lib/host";
import { demoRedirectLocation } from "@/lib/domain-redirect";
import { getSiteRouting } from "@/lib/redirect-lookup";
import { GERER_PATH, parseToken, sessionCookie } from "@/lib/gerer";
import { pageOverridesRedirect } from "@/lib/pages";
import { findRedirect, isKnownRoute, normalizeRequestPath } from "@/lib/redirects";

/**
 * Routage multi-tenant (ex-middleware.ts, renommé `proxy` depuis Next.js 16).
 *
 *   boulangerie-martin.<domaine>/           -> /boulangerie-martin.<domaine>
 *   www.boulangerie-martin.fr/mentions-legales -> /www.boulangerie-martin.fr/mentions-legales
 *   <domaine>/                              -> /root
 *
 * Toute requête est réécrite : un chemin tapé à la main (ex. <domaine>/autre-site.<domaine>)
 * devient /root/autre-site.<domaine> et tombe en 404. Aucun accès croisé entre sites.
 *
 * Chemin inconnu d'un site client : on cherche d'abord une redirection 301 de l'ancien site
 * (`site_config.redirects`). Le proxy tourne dans le runtime Node (défaut Next 16) : `fetch` y est permis.
 */
/** URL absolue de destination : hôte demandé (en-tête `host`, validé), https si `x-forwarded-proto` le dit. */
function redirectUrl(request: NextRequest, destination: string): URL {
  const host = request.headers.get("host")?.trim() ?? "";
  const safeHost = /^[a-z0-9.-]{1,253}(:\d{1,5})?$/i.test(host) ? host : request.nextUrl.host;
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  const protocol = forwarded === "https" ? "https:" : request.nextUrl.protocol;
  return new URL(destination, `${protocol}//${safeHost}`);
}

/** Espace de gestion : jamais indexé, jamais mis en cache, aucun référent transmis. */
function setGererHeaders(response: NextResponse): void {
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
}

export async function proxy(request: NextRequest) {
  // Aucun domaine en dur : sans PREVIEW_BASE_DOMAIN (ni ROOT_DOMAIN), aucun site n'est servi.
  const rootDomain = process.env.PREVIEW_BASE_DOMAIN || process.env.ROOT_DOMAIN;
  if (!rootDomain) {
    return new NextResponse("Not Found", { status: 404 });
  }
  const marketingDomain = normalizeHost(process.env.MARKETING_DOMAIN ?? null) ?? rootDomain;
  const key = siteKeyFromHost(request.headers.get("host"), rootDomain, marketingDomain);
  if (!key) {
    return new NextResponse("Not Found", { status: 404 });
  }

  // Espace de gestion : jamais redirigé vers le domaine du client (le jeton de l'URL et le cookie restent sur cet hôte).
  const isGerer = key !== ROOT_KEY && (request.nextUrl.pathname === GERER_PATH || request.nextUrl.pathname.startsWith(`${GERER_PATH}/`));

  if (key !== ROOT_KEY && !isGerer) {
    const path = normalizeRequestPath(request.nextUrl.pathname);
    const onDemo = parseSiteKey(key, rootDomain)?.kind === "slug";
    // Adresse de démo : une lecture (cache mémoire) pour toute requête, car un domaine client confirmé
    // redirige tous les chemins. Plafond atteint ou erreur : pas de redirection, la démo s'affiche.
    const routing = onDemo || (path !== null && !isKnownRoute(path)) ? await getSiteRouting(key) : null;
    if (routing && onDemo) {
      const location = demoRedirectLocation({
        requestHost: normalizeHost(request.headers.get("host")),
        pathname: request.nextUrl.pathname,
        preview: request.nextUrl.searchParams.get("apercu") === "1",
        domainRedirect: routing.domainRedirect,
      });
      if (location) {
        const response = NextResponse.redirect(location, 301);
        response.headers.set("Cache-Control", "public, max-age=300");
        return response;
      }
    }
    if (routing && path !== null && !isKnownRoute(path)) {
      // Une page présente (ex. /avis) gagne sur une redirection de même source.
      const destination = pageOverridesRedirect(routing.pageSlugs, path) ? null : findRedirect(routing.redirects, path);
      // Hôte conservé, query de la requête volontairement non reprise.
      if (destination) {
        const response = NextResponse.redirect(redirectUrl(request, destination), 301);
        response.headers.set("Cache-Control", "public, max-age=3600");
        return response;
      }
    }
  }

  if (isGerer && request.method === "GET" && request.nextUrl.pathname.replace(/\/+$/, "") === GERER_PATH && request.nextUrl.searchParams.has("token")) {
    // Lien de gestion : le jeton passe dans un cookie HttpOnly puis disparaît de l'URL (303) ; il n'est jamais rendu ni logué.
    const token = parseToken(request.nextUrl.searchParams.get("token"));
    const response = NextResponse.redirect(redirectUrl(request, token ? GERER_PATH : `${GERER_PATH}?erreur=lien`), 303);
    if (token) response.cookies.set(sessionCookie(token, request.headers.get("host")));
    setGererHeaders(response);
    return response;
  }

  const url = request.nextUrl.clone();
  url.pathname = `/${key}${url.pathname === "/" ? "" : url.pathname}`;
  const response = NextResponse.rewrite(url);
  if (isGerer) setGererHeaders(response);
  return response;
}

export const config = {
  matcher: [
    // Tout sauf : API, assets Next.js, fichiers statiques.
    "/((?!api/|_next/static|_next/image|favicon\\.ico|.*\\.(?:png|jpe?g|gif|svg|webp|avif|ico|txt|xml)$).*)",
  ],
};
