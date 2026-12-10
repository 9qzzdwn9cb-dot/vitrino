import { z } from "zod";

import { getAdmin } from "@/lib/auth";
import { buildSiteExport, exportFilename, QUOTE_EXPORT_COLUMNS, type ExportQuote } from "@/lib/site-export";
import { adminDb } from "@/lib/supabase/admin";

/**
 * GET /commerces/<id>/export : téléchargement JSON des données du site (config, photos, demandes de devis).
 * Réservé au fondateur (getAdmin : 401 sans redirection, adapté à un téléchargement).
 */

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(_request: Request, ctx: RouteContext<"/commerces/[id]/export">) {
  if (!(await getAdmin())) return json({ error: "Non autorisé." }, 401);
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return json({ error: "Identifiant invalide." }, 400);

  const db = adminDb();
  const { data: business, error } = await db.from("businesses").select("name, slug, custom_domain, site_config").eq("id", id).maybeSingle();
  if (error) {
    console.error("[export] lecture du commerce :", error.message);
    return json({ error: "Lecture impossible." }, 500);
  }
  if (!business) return json({ error: "Commerce introuvable." }, 404);
  const cfg: unknown = business.site_config;
  if (cfg === null || (typeof cfg === "object" && !Array.isArray(cfg) && Object.keys(cfg).length === 0)) return json({ error: "Rien à exporter : données du site déjà supprimées." }, 409);

  // Demandes de devis : si la lecture échoue, l'export reste utile (config + photos) et signale quoteRequestsError.
  const quotes: ExportQuote[] = [];
  let quotesFailed = false;
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error: qError } = await db
      .from("quote_requests")
      .select(QUOTE_EXPORT_COLUMNS)
      .eq("business_id", id)
      .order("created_at")
      .order("id")
      .range(from, from + 999);
    if (qError) {
      console.error("[export] demandes de devis :", qError.message);
      quotesFailed = true;
      break;
    }
    quotes.push(...((data ?? []) as ExportQuote[]));
    if (!data || data.length < 1000) break;
  }

  const body = buildSiteExport({
    now: new Date(),
    business: { name: String(business.name), slug: String(business.slug), customDomain: (business.custom_domain as string | null) ?? null },
    siteConfig: business.site_config,
    quoteRequests: quotesFailed ? null : quotes,
  });
  return new Response(JSON.stringify(body, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFilename(String(business.slug))}"`,
      "Cache-Control": "no-store",
    },
  });
}
