import "server-only";

import { z } from "zod";

const envSchema = z.object({
  SUPABASE_URL: z.url({ protocol: /^https$/ }),
  SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  SUPABASE_SECRET_KEY: z.string().startsWith("sb_secret_"),
  DASHBOARD_ADMIN_EMAILS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((email) => email.trim().toLowerCase())
        .filter(Boolean),
    ),
  // URL publique du dashboard : seule base utilisée pour les liens de connexion et redirections
  // (jamais dérivée des en-têtes Host/Origin de la requête).
  DASHBOARD_URL: z.url().default("http://localhost:3001"),
  SITE_TEMPLATE_URL: z.url().default("http://localhost:3000"),
  SITE_PREVIEW_URL: z.string().includes("{slug}").default("http://{slug}.localhost:3000"),
  REVALIDATE_SECRET: z.string().min(32).optional(),
  BRAND_NAME: z.string().min(1).max(40).default("Vitrino"),
  // Domaines de la marque : jamais attribuables à un client (même logique que site-template).
  PREVIEW_BASE_DOMAIN: z.string().min(1).default("vitrino.test"),
  MARKETING_DOMAIN: z.string().min(1).optional(),
  VITRO_API_URL: z.url().default("http://localhost:8000"),
  VITRO_API_SECRET: z.string().min(32).optional(),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | undefined;

/** Variables serveur du dashboard. Aucune n'est exposée au navigateur. */
export function env(): Env {
  cached ??= envSchema.parse({
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
    SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY,
    DASHBOARD_ADMIN_EMAILS: process.env.DASHBOARD_ADMIN_EMAILS,
    DASHBOARD_URL: process.env.DASHBOARD_URL || undefined,
    SITE_TEMPLATE_URL: process.env.SITE_TEMPLATE_URL || undefined,
    SITE_PREVIEW_URL: process.env.SITE_PREVIEW_URL || undefined,
    REVALIDATE_SECRET: process.env.REVALIDATE_SECRET || undefined,
    BRAND_NAME: process.env.BRAND_NAME || undefined,
    PREVIEW_BASE_DOMAIN: process.env.PREVIEW_BASE_DOMAIN || process.env.ROOT_DOMAIN || undefined,
    MARKETING_DOMAIN: process.env.MARKETING_DOMAIN || undefined,
    VITRO_API_URL: process.env.VITRO_API_URL || undefined,
    VITRO_API_SECRET: process.env.VITRO_API_SECRET || undefined,
  });
  return cached;
}

/** Lien d'aperçu depuis le QG : marqué « apercu » pour ne pas compter dans les visites des démos. */
export function sitePreviewUrl(slug: string): string {
  const url = new URL(env().SITE_PREVIEW_URL.replace("{slug}", slug));
  url.searchParams.set("apercu", "1");
  return url.toString();
}

/** Adresse publique d'une démo (sans le marqueur d'aperçu) : celle qu'on donne au commerçant. */
export function publicDemoUrl(slug: string): string {
  return new URL(env().SITE_PREVIEW_URL.replace("{slug}", slug)).toString().replace(/\/$/, "");
}

/** Domaines de la marque, interdits comme domaine client. */
export function reservedDomains(): string[] {
  const { PREVIEW_BASE_DOMAIN, MARKETING_DOMAIN } = env();
  return [PREVIEW_BASE_DOMAIN, ...(MARKETING_DOMAIN ? [MARKETING_DOMAIN] : [])];
}
