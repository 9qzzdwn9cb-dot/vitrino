import { MAX_BANNER_FORM_BYTES } from "@/lib/gerer";
import { backToGerer, gererContext, isConfigured } from "@/lib/gerer-request";
import { postExport } from "@/lib/merchant-api";

/**
 * POST /gerer/export : télécharge l'archive .zip du site, générée par le backend (jeton vérifié côté backend).
 * Aucun corps à lire : il est ignoré.
 */
export async function POST(request: Request, { params }: RouteContext<"/[site]/gerer/export">) {
  const ctx = await gererContext(request, (await params).site);
  if (ctx instanceof Response) return ctx;
  if (!isConfigured()) return backToGerer(ctx, { erreur: "indisponible" });
  if (!ctx.token) return backToGerer(ctx, { erreur: "lien" }, true);

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BANNER_FORM_BYTES) return new Response("Payload Too Large", { status: 413 });

  const result = await postExport(ctx.slug, ctx.token);
  if (!result.ok) return backToGerer(ctx, { erreur: result.code }, result.code === "lien");
  return new Response(result.body, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${result.filename}"`,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
      "Referrer-Policy": "no-referrer",
    },
  });
}
