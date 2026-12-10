import { backToGerer, gererContext } from "@/lib/gerer-request";

/** GET /gerer/lien-invalide : la page y renvoie quand le backend refuse le jeton ; supprime le cookie puis revient. */
export async function GET(request: Request, { params }: RouteContext<"/[site]/gerer/lien-invalide">) {
  const ctx = await gererContext(request, (await params).site);
  if (ctx instanceof Response) return ctx;
  return backToGerer(ctx, { erreur: "lien" }, true);
}
