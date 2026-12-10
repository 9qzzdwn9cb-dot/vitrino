import "server-only";

import { env } from "@/lib/env";

/** Vide le cache du site public (badge, visibilité) via POST <site-template>/api/revalidate. Non bloquant : renvoie false si le cache n'a pas pu être vidé. */
export async function revalidateSite(slug: string, customDomain: string | null): Promise<boolean> {
  const { SITE_TEMPLATE_URL, REVALIDATE_SECRET } = env();
  if (!REVALIDATE_SECRET) return false;
  try {
    const res = await fetch(`${SITE_TEMPLATE_URL.replace(/\/$/, "")}/api/revalidate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${REVALIDATE_SECRET}`, "Content-Type": "application/json" },
      body: JSON.stringify(customDomain ? { slug, domain: customDomain } : { slug }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) console.warn(`[dashboard] revalidation de ${slug} : HTTP ${res.status}`);
    return res.ok;
  } catch (error) {
    console.warn(`[dashboard] revalidation de ${slug} impossible`, error);
    return false;
  }
}
