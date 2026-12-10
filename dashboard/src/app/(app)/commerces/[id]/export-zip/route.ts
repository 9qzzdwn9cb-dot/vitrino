import { z } from "zod";

import { ApiError, callApiBytes } from "@/lib/api";
import { getAdmin } from "@/lib/auth";
import { zipFilenameFrom } from "@/lib/site-export";
import { adminDb } from "@/lib/supabase/admin";

/**
 * GET /commerces/<id>/export-zip : archive .zip du site (textes, données, photos utilisées, demandes de devis),
 * générée par le backend. Réservé au fondateur (getAdmin : 401 sans redirection).
 */

const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(_request: Request, ctx: RouteContext<"/commerces/[id]/export-zip">) {
  if (!(await getAdmin())) return json({ error: "Non autorisé." }, 401);
  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return json({ error: "Identifiant invalide." }, 400);

  const { data: business, error } = await adminDb().from("businesses").select("slug").eq("id", id).maybeSingle();
  if (error) {
    console.error("[export-zip] lecture du commerce :", error.message);
    return json({ error: "Lecture impossible." }, 500);
  }
  if (!business) return json({ error: "Commerce introuvable." }, 404);
  const slug = String(business.slug);
  if (!/^[a-z0-9-]{1,63}$/.test(slug)) return json({ error: "Export indisponible." }, 500);

  try {
    const { body, contentDisposition } = await callApiBytes(`/businesses/${slug}/export.zip`, { timeoutMs: 90_000 });
    return new Response(body, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${zipFilenameFrom(contentDisposition)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    if (e instanceof ApiError && [404, 409, 422].includes(e.status)) return json({ error: e.message }, e.status);
    console.error("[export-zip] backend :", e instanceof ApiError ? e.status : "erreur inconnue");
    return json({ error: "Export indisponible pour le moment, réessayez plus tard." }, 502);
  }
}
