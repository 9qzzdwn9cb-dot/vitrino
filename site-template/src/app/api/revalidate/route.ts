import { timingSafeEqual } from "node:crypto";

import { revalidateTag } from "next/cache";
import { z } from "zod";

import { env } from "@/lib/env";
import { forgetSiteRouting } from "@/lib/redirect-lookup";
import { siteTags } from "@/lib/site";

/**
 * Invalidation à la demande, appelée par le backend (Copywriter, Concierge,
 * changement de statut) après écriture en base.
 *
 *   POST /api/revalidate
 *   Authorization: Bearer <REVALIDATE_SECRET>
 *   { "slug": "boulangerie-martin", "domain": "www.boulangerie-martin.fr" }
 */
const bodySchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(63),
  domain: z.string().toLowerCase().max(253).optional(),
});

function isAuthorized(header: string | null, secret: string): boolean {
  const expected = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(header ?? "");
  return received.length === expected.length && timingSafeEqual(received, expected);
}

export async function POST(request: Request) {
  const secret = env().REVALIDATE_SECRET;
  if (!secret) {
    return Response.json({ error: "REVALIDATE_SECRET non configuré" }, { status: 500 });
  }
  if (!isAuthorized(request.headers.get("authorization"), secret)) {
    return Response.json({ error: "Non autorisé" }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "Corps invalide", details: z.flattenError(parsed.error) }, { status: 400 });
  }

  const tags = [siteTags.slug(parsed.data.slug)];
  if (parsed.data.domain) tags.push(siteTags.domain(parsed.data.domain));

  // Webhook externe : expiration immédiate (pas de contenu périmé servi).
  for (const tag of tags) revalidateTag(tag, { expire: 0 });

  // Cache mémoire du proxy (redirections, domaine confirmé) : vidé pour les clés de ce site.
  const { PREVIEW_BASE_DOMAIN } = env();
  forgetSiteRouting(`${parsed.data.slug}.${PREVIEW_BASE_DOMAIN}`);
  forgetSiteRouting(`${parsed.data.slug}.localhost`);
  if (parsed.data.domain) forgetSiteRouting(parsed.data.domain);

  return Response.json({ revalidated: tags, now: Date.now() });
}
