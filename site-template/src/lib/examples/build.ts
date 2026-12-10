import type { PublicSite } from "@/lib/site";
import { siteConfigSchema, type SiteConfig } from "@/lib/site-config";

/**
 * Pages d'exemple du domaine racine : commerces 100 % fictifs, rendus par le MÊME moteur que les sites clients,
 * à partir de données du dépôt (aucune base de données). Validées par le zod `site-config.ts` à chaque rendu
 * (donc au build : une donnée invalide fait échouer la construction, jamais une page cassée en ligne).
 */

/**
 * Le schéma exige des URL https:// pour les images (images du bucket des clients). Les exemples utilisent des fichiers
 * locaux de `public/` : on valide avec une origine de substitution, puis on la retire.
 */
const STAND_IN = "https://exemple.invalid";
const LOCAL_PREFIX = "/exemples/";

function mapLocalPaths(value: unknown, transform: (path: string) => string): unknown {
  if (typeof value === "string") return value.startsWith(LOCAL_PREFIX) || value.startsWith(STAND_IN + LOCAL_PREFIX) ? transform(value) : value;
  if (Array.isArray(value)) return value.map((item) => mapLocalPaths(item, transform));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapLocalPaths(item, transform)]));
  }
  return value;
}

export type ExampleDef = {
  slug: string;
  name: string;
  /** Métier affiché (« coiffure »…). */
  niche: string;
  /** Contenu au format JSON du contrat `site_config` (camelCase). Images : chemins locaux `/exemples/...`. */
  config: unknown;
};

export function buildExampleSite(def: ExampleDef): PublicSite {
  const standIn = mapLocalPaths(def.config, (path) => `${STAND_IN}${path}`);
  const parsed = siteConfigSchema.safeParse(standIn);
  if (!parsed.success) {
    throw new Error(`Exemple « ${def.slug} » invalide : ${parsed.error.message}`);
  }
  const config = mapLocalPaths(parsed.data, (path) => path.replace(STAND_IN, "")) as SiteConfig;
  return {
    slug: def.slug,
    name: def.name,
    status: "ACTIVE",
    plan: "ESSENTIEL",
    config,
    customDomain: null,
    niche: def.niche,
    bannerActive: false,
    quoteState: "hidden",
    hibernating: false,
  };
}
