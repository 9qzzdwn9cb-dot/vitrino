import { cacheLife, cacheTag } from "next/cache";
import { z } from "zod";

import { env } from "@/lib/env";
import { isBannerActive, secondsUntilBannerChange } from "@/lib/flash-banner";
import { isHibernating, secondsUntilHibernation } from "@/lib/hibernation";
import { parseSiteConfig, sitePlanSchema, siteStatusSchema, type SiteConfig, type SitePlan, type SiteStatus } from "@/lib/site-config";

export type PublicSite = {
  slug: string;
  name: string;
  status: SiteStatus;
  /** Formule ; null = non définie (traitée comme Essentiel) ou RPC pas encore migrée. */
  plan: SitePlan | null;
  config: SiteConfig;
  /** Domaine du client, forme canonique `www.<apex>` ; null = aucun (ou RPC pas encore migrée). */
  customDomain: string | null;
  /** Métier affiché (« boulangerie »…), sert au type Schema.org ; null = inconnu ou RPC pas migrée. */
  niche: string | null;
  /**
   * Le bandeau d'annonce est-il à afficher MAINTENANT (jour de Paris) ? Calculé ici, dans le scope
   * `use cache`, car la page est mise en cache (pas de `new Date()` au rendu) ; la durée de vie du
   * cache s'arrête pile au prochain changement d'état, donc la valeur reste exacte.
   */
  bannerActive: boolean;
  /**
   * Module « demande de devis » : "active" (le formulaire envoie : essai, ou client Premium),
   * "preview" (démo / non client : aperçu désactivé), "hidden" (section absente ou client Essentiel).
   */
  quoteState: QuoteState;
  /**
   * Essai en veille (TRIAL depuis plus de 7 jours, dès minuit Paris du jour J+8) : site flouté, aucun
   * comptage, devis et fiche contact désactivés. Calculé dans le scope `use cache` (comme `bannerActive`) ;
   * le cache expire pile à l'entrée en veille. Toujours false si la migration 017 n'est pas appliquée.
   */
  hibernating: boolean;
};

export type QuoteState = "active" | "preview" | "hidden";

/** Même règle que la RPC `submit_quote_request`, plus le masquage chez un client Essentiel. */
export function quoteStateFor(status: SiteStatus, plan: SitePlan | null, config: SiteConfig): QuoteState {
  if (!config.sections?.some((section) => section.type === "quote_request")) return "hidden";
  if (status === "TRIAL") return "active";
  if (status === "ACTIVE" || status === "PAST_DUE") return plan === "PREMIUM" ? "active" : "hidden";
  return "preview";
}

export type SiteQuery = { slug: string } | { domain: string };

const rowSchema = z.object({
  slug: z.string(),
  name: z.string(),
  status: siteStatusSchema,
  // Absent (ancienne RPC) ou valeur inconnue : null.
  plan: sitePlanSchema.nullish().catch(null),
  site_config: z.unknown(),
  // Absents tant que la migration 015 n'est pas appliquée : null.
  custom_domain: z.string().nullish().catch(null),
  niche: z.string().nullish().catch(null),
  // Migration 024 : lu par le proxy ; sans effet sur le rendu. Absent ou illisible : null.
  domain_redirect: z.boolean().nullish().catch(null),
  // Absent tant que la migration 017 n'est pas appliquée (ou valeur illisible) : null = pas de veille.
  trial_started_at: z
    .string()
    .nullish()
    .transform((value) => (value && !Number.isNaN(Date.parse(value)) ? new Date(value) : null))
    .catch(null),
});

/** Tags de cache, à invalider par /api/revalidate. */
export const siteTags = {
  slug: (slug: string) => `slug:${slug}`,
  domain: (domain: string) => `domain:${domain}`,
};

/**
 * Lit un site publié via la fonction SQL `get_public_site` (clé publishable,
 * RLS fermé : c'est le seul accès autorisé). Résultat mis en cache et tagué :
 *  - par la clé de recherche (pour qu'un site nouvellement publié apparaisse),
 *  - par le slug trouvé (pour que le Concierge invalide toutes ses URLs).
 * Une erreur réseau/Supabase est levée (jamais mise en cache).
 */
export async function getPublicSite(query: SiteQuery): Promise<PublicSite | null> {
  "use cache";
  // Durée de vie : « hours » (filet de sécurité ; l'invalidation normale passe par les tags),
  // raccourcie plus bas UNIQUEMENT si un bandeau doit apparaître ou disparaître bientôt.

  if ("slug" in query) cacheTag(siteTags.slug(query.slug));
  else cacheTag(siteTags.domain(query.domain));

  const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } = env();
  const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/get_public_site`, {
    method: "POST",
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      p_slug: "slug" in query ? query.slug : null,
      p_domain: "domain" in query ? query.domain : null,
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    throw new Error(`get_public_site a échoué : HTTP ${response.status}`);
  }

  const rows = z.array(rowSchema).max(1).parse(await response.json());
  const row = rows[0];
  if (!row) {
    cacheLife("hours");
    return null;
  }

  cacheTag(siteTags.slug(row.slug));

  const config = parseSiteConfig(row.site_config, row.slug);
  if (!config) {
    cacheLife("hours");
    return null;
  }

  // Ce cache (et donc la page qui en dépend) expire au prochain changement d'état : apparition ou
  // disparition du bandeau, ou entrée en veille d'un essai (minuit de Paris), jamais plus tard qu'une
  // heure. Sans échéance : « hours ».
  const now = new Date();
  const untilBanner = config.flashBanner ? secondsUntilBannerChange(config.flashBanner, now) : null;
  const untilSleep = secondsUntilHibernation(row.status, row.trial_started_at, now);
  const untilChange = untilBanner === null ? untilSleep : untilSleep === null ? untilBanner : Math.min(untilBanner, untilSleep);
  if (untilChange === null) {
    cacheLife("hours");
  } else if (untilChange >= 3600) {
    cacheLife({ revalidate: 3600, expire: 86_400 });
  } else {
    // `expire` reste >= 5 min : en dessous, Next.js sort l'entrée du prérendu et la page échoue
    // (« uncached or runtime data during prerendering »). Au-delà de `revalidate`, la 1re requête
    // reçoit l'ancienne version pendant que la nouvelle se prépare.
    cacheLife({ revalidate: untilChange, expire: untilChange + 300 });
  }
  const hibernating = isHibernating(row.status, row.trial_started_at, now);

  return {
    slug: row.slug,
    name: row.name,
    status: row.status,
    plan: row.plan ?? null,
    config,
    customDomain: row.custom_domain ? row.custom_domain.toLowerCase() : null,
    niche: row.niche ?? null,
    bannerActive: config.flashBanner ? isBannerActive(config.flashBanner, now) : false,
    quoteState: hibernating ? "hidden" : quoteStateFor(row.status, row.plan ?? null, config),
    hibernating,
  };
}
