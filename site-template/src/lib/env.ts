import { z } from "zod";

import { founderWhatsapp } from "./hibernation.ts";

/**
 * Variables d'environnement serveur (aucune n'est préfixée NEXT_PUBLIC_ :
 * elles ne sont jamais envoyées au navigateur).
 */
const envSchema = z.object({
  SUPABASE_URL: z.url({ protocol: /^https$/ }),
  SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  PREVIEW_BASE_DOMAIN: z.string().min(1).default("vitrino.test"),
  MARKETING_DOMAIN: z.string().min(1).optional(),
  BRAND_NAME: z.string().min(1).max(40).default("Vitrino"),
  REVALIDATE_SECRET: z.string().min(32).optional(),
});

type RawEnv = Record<string, string | undefined>;

/** SIRET : exactement 14 chiffres (espaces tolérés, puis retirés). Sinon `undefined`. */
export function normalizeSiret(value: string | undefined): string | undefined {
  const compact = (value ?? "").replace(/\s+/g, "");
  return /^\d{14}$/.test(compact) ? compact : undefined;
}

function cleanText(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v ? v : undefined;
}

/** Prénom du fondateur (page d'accueil et SMS d'exemple) : texte nettoyé, 30 caractères au plus, sinon `undefined`. */
export function cleanFirstName(value: string | undefined): string | undefined {
  const v = cleanText(value?.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " "));
  return v && v.length <= 30 ? v : undefined;
}

/** URL http(s) du backend, sans chemin final ; sinon undefined. */
export function cleanApiUrl(value: string | undefined): string | undefined {
  const v = cleanText(value);
  if (!v) return undefined;
  try {
    const url = new URL(v);
    return url.protocol === "http:" || url.protocol === "https:" ? v.replace(/\/+$/, "") : undefined;
  } catch {
    return undefined;
  }
}

function cleanHttpsUrl(value: string | undefined): string | undefined {
  const v = cleanText(value);
  if (!v) return undefined;
  try {
    return new URL(v).protocol === "https:" ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Éléments de configuration manquants ou invalides, en français (nom de variable inclus).
 * Fonction pure : rien n'est obligatoire, le site ne plante jamais pour une valeur absente.
 */
export function configIssues(raw: RawEnv): string[] {
  const issues: string[] = [];
  if (!cleanText(raw.PREVIEW_BASE_DOMAIN) && !cleanText(raw.ROOT_DOMAIN)) {
    issues.push("PREVIEW_BASE_DOMAIN (ou ROOT_DOMAIN) n'est pas défini.");
  }
  if (!cleanText(raw.BRAND_NAME)) issues.push("BRAND_NAME n'est pas défini.");
  if (!cleanText(raw.REVALIDATE_SECRET)) issues.push("REVALIDATE_SECRET est absent.");
  // Espace de gestion /gerer : facultatif, mais l'un sans l'autre le laisse indisponible (information seulement).
  const apiUrl = cleanText(raw.VITRO_API_URL);
  const merchantSecret = cleanText(raw.MERCHANT_API_SECRET);
  if (apiUrl && !merchantSecret) issues.push("MERCHANT_API_SECRET est absent : l'espace /gerer reste indisponible.");
  if (merchantSecret && !apiUrl) issues.push("VITRO_API_URL est absent : l'espace /gerer reste indisponible.");
  if (!cleanText(raw.HOSTING_NAME)) issues.push("HOSTING_NAME est absent (mentions légales).");
  if (!cleanText(raw.HOSTING_ADDRESS)) issues.push("HOSTING_ADDRESS est absent (mentions légales).");
  if (!cleanText(raw.HOSTING_PHONE)) issues.push("HOSTING_PHONE est absent (mentions légales).");
  const hostingUrl = cleanText(raw.HOSTING_URL);
  if (hostingUrl && !hostingUrl.startsWith("https://")) issues.push("HOSTING_URL est ignoré : l'adresse doit commencer par https://.");
  if (!cleanText(raw.BRAND_LEGAL_NAME)) issues.push("BRAND_LEGAL_NAME est absent (mentions légales).");
  if (!cleanText(raw.BRAND_SIRET)) issues.push("BRAND_SIRET est absent (mentions légales).");
  else if (!normalizeSiret(raw.BRAND_SIRET)) issues.push("BRAND_SIRET est invalide : 14 chiffres attendus.");
  if (!cleanText(raw.BRAND_CONTACT)) issues.push("BRAND_CONTACT est absent (mentions légales).");
  // LCEN art. 1-1 : une entreprise individuelle éditrice publie son domicile et son téléphone.
  if (!cleanText(raw.BRAND_ADDRESS)) issues.push("BRAND_ADDRESS est absent (mentions légales : adresse de l'entreprise).");
  if (!cleanText(raw.BRAND_PHONE)) issues.push("BRAND_PHONE est absent (mentions légales : téléphone).");
  return issues;
}

export type Env = z.infer<typeof envSchema> & {
  MARKETING_DOMAIN: string;
  HOSTING_NAME?: string;
  HOSTING_ADDRESS?: string;
  HOSTING_PHONE?: string;
  HOSTING_URL?: string;
  BRAND_LEGAL_NAME?: string;
  BRAND_SIRET?: string;
  BRAND_CONTACT?: string;
  /** Adresse de l'entreprise (domicile déclaré de l'EI), publiée dans les mentions légales. */
  BRAND_ADDRESS?: string;
  /** Téléphone de l'entreprise, publié dans les mentions légales. */
  BRAND_PHONE?: string;
  /** Prénom du fondateur (facultatif) : signature de la page d'accueil et du SMS d'exemple. */
  FOUNDER_FIRST_NAME?: string;
  /** WhatsApp du fondateur (E.164 validé) : bouton « Réactiver mon site ». Absent ou invalide : undefined. */
  FOUNDER_WHATSAPP?: string;
  /** Backend (espace /gerer) : URL http(s) valide, sinon undefined. Jamais envoyé au navigateur. */
  VITRO_API_URL?: string;
  /** Secret de service des routes `/merchant/*` (≥ 32 caractères), sinon undefined. */
  MERCHANT_API_SECRET?: string;
};

let cached: Env | undefined;

export function env(): Env {
  if (cached) return cached;
  const parsed = envSchema.parse({
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY,
    PREVIEW_BASE_DOMAIN: process.env.PREVIEW_BASE_DOMAIN || process.env.ROOT_DOMAIN || undefined,
    MARKETING_DOMAIN: process.env.MARKETING_DOMAIN || undefined,
    BRAND_NAME: process.env.BRAND_NAME || undefined,
    REVALIDATE_SECRET: process.env.REVALIDATE_SECRET || undefined,
  });
  cached = {
    ...parsed,
    MARKETING_DOMAIN: parsed.MARKETING_DOMAIN ?? parsed.PREVIEW_BASE_DOMAIN,
    HOSTING_NAME: cleanText(process.env.HOSTING_NAME),
    HOSTING_ADDRESS: cleanText(process.env.HOSTING_ADDRESS),
    HOSTING_PHONE: cleanText(process.env.HOSTING_PHONE),
    HOSTING_URL: cleanHttpsUrl(process.env.HOSTING_URL),
    BRAND_LEGAL_NAME: cleanText(process.env.BRAND_LEGAL_NAME),
    BRAND_SIRET: normalizeSiret(process.env.BRAND_SIRET),
    BRAND_CONTACT: cleanText(process.env.BRAND_CONTACT),
    BRAND_ADDRESS: cleanText(process.env.BRAND_ADDRESS),
    BRAND_PHONE: cleanText(process.env.BRAND_PHONE),
    VITRO_API_URL: cleanApiUrl(process.env.VITRO_API_URL),
    MERCHANT_API_SECRET: (process.env.MERCHANT_API_SECRET?.trim().length ?? 0) >= 32 ? process.env.MERCHANT_API_SECRET?.trim() : undefined,
    FOUNDER_FIRST_NAME: cleanFirstName(process.env.FOUNDER_FIRST_NAME),
    FOUNDER_WHATSAPP: founderWhatsapp(process.env.FOUNDER_WHATSAPP) ?? undefined,
  };
  if (!cached.FOUNDER_WHATSAPP) {
    // Une seule fois par processus (l'env est mis en cache) : le bouton « Réactiver mon site » d'un essai en veille serait masqué.
    console.warn("[veille] FOUNDER_WHATSAPP est absent ou invalide (format +33612345678) : le bouton « Réactiver mon site » est masqué.");
  }
  return cached;
}
