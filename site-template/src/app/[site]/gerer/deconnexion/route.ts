import { backToGerer, gererContext } from "@/lib/gerer-request";

/** POST /gerer/deconnexion : supprime le cookie de cet appareil (le lien lui-même reste valable côté serveur). */
export async function POST(request: Request, { params }: RouteContext<"/[site]/gerer/deconnexion">) {
  const ctx = await gererContext(request, (await params).site);
  if (ctx instanceof Response) return ctx;
  return backToGerer(ctx, { erreur: "lien" }, true);
}
