import { env } from "@/lib/env";
import { domainRedirectOf } from "@/lib/domain-redirect";
import { parseSiteKey } from "@/lib/host";
import { pageSlugsOf } from "@/lib/pages";
import { sanitizeRedirects, type Redirects } from "@/lib/redirects";

/**
 * Lecture des redirections d'un site pour le proxy, avec un cache EN MÉMOIRE du processus (le proxy ne
 * peut pas utiliser `use cache`). Même source que le site : RPC `get_public_site`, clé publishable
 * uniquement. Toute erreur = pas de redirection (le proxy retombe sur la réécriture, donc un 404).
 */

const TTL_OK_MS = 5 * 60_000;
const TTL_ERROR_MS = 30_000;
const FETCH_TIMEOUT_MS = 1_500;
const MAX_ENTRIES = 500;
/** Plafond global de lectures Supabase par minute (protège contre le balayage de chemins/hôtes). */
const MAX_FETCHES_PER_MINUTE = 60;

/** Ce que le proxy retient d'un site : redirections 301 et slugs des pages présentes (la page gagne sur une redirection). */
export type SiteRouting = { redirects: Redirects | null; pageSlugs: string[]; domainRedirect: string | null };
const NONE: SiteRouting = { redirects: null, pageSlugs: [], domainRedirect: null };

// Le cache vit sur globalThis : la route /api/revalidate et le proxy peuvent être compilés en modules
// distincts dans un même processus ; ainsi ils partagent la même table.
type Entry = { routing: SiteRouting; expiresAt: number };
const shared = globalThis as unknown as { __vitroRoutingCache?: Map<string, Entry> };
const cache: Map<string, Entry> = (shared.__vitroRoutingCache ??= new Map<string, Entry>());

const inFlight = new Map<string, Promise<SiteRouting>>();
let windowStart = 0;
let windowCount = 0;

function takeFetchSlot(now: number): boolean {
  if (now - windowStart >= 60_000) {
    windowStart = now;
    windowCount = 0;
  }
  if (windowCount >= MAX_FETCHES_PER_MINUTE) return false;
  windowCount += 1;
  return true;
}

/** Oublie l'entrée d'une clé d'hôte (appelé par /api/revalidate : prise en compte immédiate). */
export function forgetSiteRouting(key: string): void {
  cache.delete(key);
  inFlight.delete(key);
}

function remember(key: string, routing: SiteRouting, ttl: number, now: number): void {
  if (!cache.has(key) && cache.size >= MAX_ENTRIES) {
    // Éviction simple : d'abord les entrées expirées, sinon la plus ancienne insérée.
    for (const [k, entry] of cache) if (entry.expiresAt <= now) cache.delete(k);
    if (cache.size >= MAX_ENTRIES) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
  }
  cache.set(key, { routing, expiresAt: now + ttl });
}

async function fetchRouting(key: string): Promise<SiteRouting> {
  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, PREVIEW_BASE_DOMAIN } = env();
  const lookup = parseSiteKey(key, PREVIEW_BASE_DOMAIN);
  if (!lookup || lookup.kind === "root") return NONE;

  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_public_site`, {
    method: "POST",
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      p_slug: lookup.kind === "slug" ? lookup.slug : null,
      p_domain: lookup.kind === "domain" ? lookup.domain : null,
    }),
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);

  const rows: unknown = await response.json();
  const row = Array.isArray(rows) ? rows[0] : null;
  if (typeof row !== "object" || row === null || !("site_config" in row)) return NONE;
  const config = row.site_config;
  if (typeof config !== "object" || config === null) return NONE;
  return {
    redirects: "redirects" in config ? sanitizeRedirects(config.redirects) : null,
    pageSlugs: "pages" in config ? pageSlugsOf(config.pages) : [],
    domainRedirect: domainRedirectOf(row),
  };
}

/** Routage du site désigné par la clé d'hôte du proxy (redirections, pages), ou rien (aucune, ou erreur). */
export async function getSiteRouting(key: string): Promise<SiteRouting> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) return hit.routing;

  const pending = inFlight.get(key);
  if (pending) return pending;
  // Plafond atteint : pas de redirection, rien n'est mis en cache.
  if (!takeFetchSlot(now)) return NONE;

  const read = (async (): Promise<SiteRouting> => {
    try {
      const routing = await fetchRouting(key);
      remember(key, routing, TTL_OK_MS, Date.now());
      return routing;
    } catch (error) {
      console.error("[site-template] lecture des redirections impossible", error instanceof Error ? error.message : "erreur");
      remember(key, NONE, TTL_ERROR_MS, Date.now());
      return NONE;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, read);
  return read;
}
