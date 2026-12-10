import { contactFormSchema } from "@/lib/contact-form";
import { env } from "@/lib/env";
import { formField, formRedirect, isSilentDrop, readFormData, requestSiteOrigin } from "@/lib/form-request";
import { ROOT_KEY, siteKeyFromHost } from "@/lib/host";

/**
 * Formulaire de contact de la page d'accueil : POST /api/contact (formulaire HTML natif, marche sans JavaScript).
 * Domaine RACINE uniquement (404 sur un site client). L'écriture passe par la RPC `submit_contact_request`
 * (clé publishable) qui revérifie chaque champ. Aucune donnée du formulaire dans les logs ; aucune IP ni cookie stocké.
 */
function redirect(origin: string, path: "/contact/merci" | "/contact/erreur"): Response {
  return formRedirect(origin, path);
}

export async function POST(request: Request) {
  const site = requestSiteOrigin(request);
  if (!site) return new Response("Bad Request", { status: 400 });
  const { rawHost, origin } = site;

  let config: ReturnType<typeof env>;
  try {
    config = env();
  } catch (error) {
    console.error("[contact] configuration invalide :", error instanceof Error ? error.name : "erreur inconnue");
    return new Response("Service Unavailable", { status: 503 });
  }
  const { PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = config;
  if (siteKeyFromHost(rawHost, PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN) !== ROOT_KEY) {
    return new Response("Not Found", { status: 404 });
  }

  const intake = await readFormData(request, site, "/contact/erreur");
  if (!intake.ok) return intake.response;
  const data = intake.data;

  // Robots, champ piège rempli, envoi trop rapide : succès silencieux, rien n'est écrit.
  if (isSilentDrop(request, data)) return redirect(origin, "/contact/merci");

  const parsed = contactFormSchema.safeParse({
    name: formField(data, "name"),
    business: formField(data, "business"),
    phone: formField(data, "phone"),
    email: formField(data, "email"),
    // Un navigateur compte \n pour 1 caractère mais envoie \r\n : normaliser avant validation.
    message: formField(data, "message").replace(/\r\n?/g, "\n"),
  });
  if (!parsed.success) return redirect(origin, "/contact/erreur");
  const form = parsed.data;

  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/submit_contact_request`, {
      method: "POST",
      headers: { apikey: SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({
        p_name: form.name,
        p_business: form.business ?? null,
        p_phone: form.phone ?? null,
        p_email: form.email ?? null,
        p_message: form.message,
      }),
      signal: AbortSignal.timeout(5_000),
      cache: "no-store",
    });
    if (!res.ok) {
      // Plafond du jour atteint (RPC : erreur 'contact quota') ou refus : page d'erreur, jamais un faux succès.
      console.error(`[contact] submit_contact_request HTTP ${res.status}`);
      return redirect(origin, "/contact/erreur");
    }
  } catch (error) {
    // Message d'erreur technique seulement (jamais le contenu du formulaire).
    console.error("[contact] envoi perdu :", error instanceof Error ? error.name : "erreur inconnue");
    return redirect(origin, "/contact/erreur");
  }
  return redirect(origin, "/contact/merci");
}
