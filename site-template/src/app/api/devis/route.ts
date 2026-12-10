import { env } from "@/lib/env";
import { formField, formRedirect, isSilentDrop, readFormData, requestSiteOrigin } from "@/lib/form-request";
import { parseSiteKey, siteKeyFromHost } from "@/lib/host";
import { quoteFormSchema } from "@/lib/quote-form";
import { isLookupHibernating } from "@/lib/resolve";

/**
 * Réception du formulaire de devis : POST /api/devis (formulaire HTML natif, marche sans JavaScript).
 * Le site est déduit du Host ; l'écriture passe uniquement par la RPC `submit_quote_request`
 * (clé publishable) qui revérifie le statut, la formule et chaque champ.
 * Aucune donnée personnelle dans les logs. Aucune IP ni cookie n'est stocké.
 */
function redirect(origin: string, path: "/devis/merci" | "/devis/erreur"): Response {
  return formRedirect(origin, path);
}

export async function POST(request: Request) {
  const site = requestSiteOrigin(request);
  if (!site) return new Response("Bad Request", { status: 400 });
  const { rawHost, origin } = site;

  const intake = await readFormData(request, site, "/devis/erreur");
  if (!intake.ok) return intake.response;
  const data = intake.data;

  // Robots, champ piège rempli, envoi trop rapide : succès silencieux, rien n'est écrit.
  if (isSilentDrop(request, data)) return redirect(origin, "/devis/merci");

  const parsed = quoteFormSchema.safeParse({
    name: formField(data, "name"),
    phone: formField(data, "phone"),
    email: formField(data, "email"),
    service: formField(data, "service"),
    // Un navigateur compte \n pour 1 caractère mais envoie \r\n : normaliser avant validation.
    message: formField(data, "message").replace(/\r\n?/g, "\n"),
  });
  if (!parsed.success) return redirect(origin, "/devis/erreur");
  const form = parsed.data;

  try {
    const { PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = env();
    const key = siteKeyFromHost(rawHost, PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN);
    const lookup = key ? parseSiteKey(key, PREVIEW_BASE_DOMAIN) : null;
    if (!lookup || lookup.kind === "root") return new Response("Not Found", { status: 404 });
    // Essai en veille : le formulaire est désactivé, refus comme pour un site sans module de devis.
    if (await isLookupHibernating(lookup, true)) return redirect(origin, "/devis/erreur");

    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/submit_quote_request`, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        p_slug: lookup.kind === "slug" ? lookup.slug : null,
        p_domain: lookup.kind === "domain" ? lookup.domain : null,
        p_name: form.name,
        p_phone: form.phone ?? null,
        p_email: form.email ?? null,
        p_service: form.service ?? null,
        p_message: form.message,
      }),
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) {
      console.error(`[devis] submit_quote_request HTTP ${res.status}`);
      return redirect(origin, "/devis/erreur");
    }
  } catch (error) {
    // Message d'erreur technique seulement (jamais le contenu du formulaire).
    console.error("[devis] envoi perdu :", error instanceof Error ? error.name : "erreur inconnue");
    return redirect(origin, "/devis/erreur");
  }
  return redirect(origin, "/devis/merci");
}
