import { isAllowedPhotoType, MAX_PHOTO_BYTES } from "@/lib/gerer";
import { backToGerer, gererContext, isConfigured, readLimited } from "@/lib/gerer-request";
import { fetchSession, postPhoto } from "@/lib/merchant-api";

/**
 * POST /gerer/photo : envoie une photo (multipart natif, 8 Mo) vers la bibliothèque du site, via le backend.
 * La photo n'est jamais posée directement sur le site : le fondateur la place depuis le QG.
 */
export async function POST(request: Request, { params }: RouteContext<"/[site]/gerer/photo">) {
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
  if (!contentType.startsWith("multipart/form-data")) return new Response("Unsupported Media Type", { status: 415 });
  // Marge de 64 Ko pour l'enveloppe multipart.
  const body = await readLimited(request, MAX_PHOTO_BYTES + 64 * 1024);
  if (!body) return backToGerer(ctx, { erreur: "photo-taille" });

  let data: FormData;
  try {
    data = await new Response(body.slice().buffer, { headers: { "content-type": rawContentType } }).formData();
  } catch {
    return backToGerer(ctx, { erreur: "erreur" });
  }
  const file = data.get("photo");
  if (!(file instanceof File) || file.size === 0) return backToGerer(ctx, { erreur: "photo-absente" });
  if (file.size > MAX_PHOTO_BYTES) return backToGerer(ctx, { erreur: "photo-taille" });
  const type = file.type.toLowerCase();
  if (!isAllowedPhotoType(type)) return backToGerer(ctx, { erreur: "photo-format" });

  const dataBase64 = Buffer.from(await file.arrayBuffer()).toString("base64");
  const result = await postPhoto(ctx.slug, ctx.token, { filename: file.name.slice(0, 100) || "photo", contentType: type, dataBase64 });
  if (!result.ok) return backToGerer(ctx, { erreur: result.code }, result.code === "lien");
  return backToGerer(ctx, { ok: "photo" });
}
