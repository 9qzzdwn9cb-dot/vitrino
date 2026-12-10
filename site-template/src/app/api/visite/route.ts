import { env } from "@/lib/env";
import { parseSiteKey, siteKeyFromHost } from "@/lib/host";
import { isLookupHibernating } from "@/lib/resolve";

/**
 * Compteur de visites anonyme : POST /api/visite (sans corps), envoyé par <VisitPing />.
 * Le site est déduit du Host ; rien n'est stocké sur le visiteur (ni IP, ni cookie).
 * Répond toujours 204 : une erreur de comptage ne doit jamais gêner le visiteur.
 */
const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|headless|lighthouse|pagespeed/i;

export async function POST(request: Request) {
  const done = new Response(null, { status: 204 });
  if (BOT_RE.test(request.headers.get("user-agent") ?? "")) return done;

  try {
    const { PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = env();
    const key = siteKeyFromHost(request.headers.get("host"), PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN);
    const lookup = key ? parseSiteKey(key, PREVIEW_BASE_DOMAIN) : null;
    if (!lookup || lookup.kind === "root") return done;
    if (await isLookupHibernating(lookup)) return done; // essai en veille : rien n'est compté
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/record_visit`, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        p_slug: lookup.kind === "slug" ? lookup.slug : null,
        p_domain: lookup.kind === "domain" ? lookup.domain : null,
      }),
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) console.error(`[visite] record_visit HTTP ${res.status}`);
  } catch (error) {
    console.error("[visite] comptage perdu :", error instanceof Error ? error.message : error);
  }
  return done;
}
