import { CLICK_KINDS } from "@/lib/click-kind";
import { env } from "@/lib/env";
import { parseSiteKey, siteKeyFromHost } from "@/lib/host";
import { isLookupHibernating } from "@/lib/resolve";

/**
 * Compteur de clics d'intention anonyme : POST /api/clic?k=CALL|DIRECTIONS|BOOKING|CONTACT, envoyé par <ClickPing />.
 * Le site est déduit du Host ; rien n'est stocké sur le visiteur (ni IP, ni cookie).
 * Répond toujours 204 : une erreur de comptage ne doit jamais gêner le visiteur.
 */
const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|headless|lighthouse|pagespeed/i;

export async function POST(request: Request) {
  const done = new Response(null, { status: 204 });
  if (BOT_RE.test(request.headers.get("user-agent") ?? "")) return done;
  const kind = new URL(request.url).searchParams.get("k") ?? "";
  if (!(CLICK_KINDS as readonly string[]).includes(kind)) return done;

  try {
    const { PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = env();
    const key = siteKeyFromHost(request.headers.get("host"), PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN);
    const lookup = key ? parseSiteKey(key, PREVIEW_BASE_DOMAIN) : null;
    if (!lookup || lookup.kind === "root") return done;
    if (await isLookupHibernating(lookup)) return done; // essai en veille : rien n'est compté
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/record_click`, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        p_slug: lookup.kind === "slug" ? lookup.slug : null,
        p_domain: lookup.kind === "domain" ? lookup.domain : null,
        p_kind: kind,
      }),
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) console.error(`[clic] record_click HTTP ${res.status}`);
  } catch (error) {
    console.error("[clic] comptage perdu :", error instanceof Error ? error.message : error);
  }
  return done;
}
