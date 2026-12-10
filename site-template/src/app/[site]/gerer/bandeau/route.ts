import { cleanBannerText, isValidBannerDate, MAX_BANNER_FORM_BYTES } from "@/lib/gerer";
import { backToGerer, gererContext, isConfigured, readLimited } from "@/lib/gerer-request";
import { fetchSession, putBanner } from "@/lib/merchant-api";

/**
 * POST /gerer/bandeau : pose ou retire le bandeau de fermeture (formulaire HTML natif).
 * Le jeton vient du cookie `gerer` (Path=/gerer), jamais du formulaire ; le texte saisi n'est ni logué ni mis dans l'URL.
 */
export async function POST(request: Request, { params }: RouteContext<"/[site]/gerer/bandeau">) {
  const ctx = await gererContext(request, (await params).site);
  if (ctx instanceof Response) return ctx;
  if (!isConfigured()) return backToGerer(ctx, { erreur: "indisponible" });
  if (!ctx.token) return backToGerer(ctx, { erreur: "lien" }, true);

  // Jeton vérifié par le backend AVANT de lire le corps : un lien révoqué ou expiré ne fait rien téléverser.
  const session = await fetchSession(ctx.slug, ctx.token);
  if (!session.ok) return backToGerer(ctx, { erreur: session.code }, session.code === "lien");

  // La casse du « boundary » multipart compte : l'en-tête est gardé tel quel pour le décodage.
  const rawContentType = request.headers.get("content-type") ?? "";
  const contentType = rawContentType.toLowerCase();
  if (!contentType.startsWith("application/x-www-form-urlencoded") && !contentType.startsWith("multipart/form-data")) {
    return new Response("Unsupported Media Type", { status: 415 });
  }
  const body = await readLimited(request, MAX_BANNER_FORM_BYTES);
  if (!body) return new Response("Payload Too Large", { status: 413 });

  let data: FormData;
  try {
    data = await new Response(body.slice().buffer, { headers: { "content-type": rawContentType } }).formData();
  } catch {
    return backToGerer(ctx, { erreur: "erreur" });
  }
  const field = (name: string): string => {
    const value = data.get(name);
    return typeof value === "string" ? value : "";
  };

  const removing = field("action") === "retirer";
  let banner: { text: string; endsOn: string } | null = null;
  if (!removing) {
    const text = cleanBannerText(field("text").replace(/\r\n?/g, "\n"));
    if (!text) return backToGerer(ctx, { erreur: "texte" });
    const endsOn = field("endsOn");
    if (!isValidBannerDate(endsOn, new Date())) return backToGerer(ctx, { erreur: "date" });
    banner = { text, endsOn };
  }

  const result = await putBanner(ctx.slug, ctx.token, banner);
  if (!result.ok) return backToGerer(ctx, { erreur: result.code }, result.code === "lien");
  return backToGerer(ctx, { ok: removing ? "retrait" : "bandeau" });
}
