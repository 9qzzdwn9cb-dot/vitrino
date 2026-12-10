import { z } from "zod";

import { sanitizePages, subPageSchema, MAX_PAGES } from "./pages.ts";
import { sanitizeFocalPoints } from "./focal.ts";
import { redirectsSchema, sanitizeRedirects } from "./redirects.ts";
import { COMPOSITIONS } from "./compositions.ts";

/**
 * Miroir front du contrat Pydantic `backend/schemas/site_config.py`.
 * Le backend valide déjà avant écriture ; ici on re-valide avant rendu
 * (défense en profondeur : un JSON corrompu en base donne un 404 propre,
 * jamais un lien `javascript:` ou une iframe arbitraire).
 *
 * Objets non stricts : un champ ajouté plus tard côté backend ne casse pas le front.
 */

const text = (max: number) => z.string().trim().min(1).max(max);
const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

const httpsUrl = z.string().max(2048).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.length > 0;
  } catch {
    return false;
  }
}, "URL https:// attendue");

const GOOGLE_MAPS_HOSTS = new Set([
  "www.google.com",
  "google.com",
  "maps.google.com",
  "www.google.fr",
  "google.fr",
]);

const googleMapsEmbedUrl = httpsUrl.refine((value) => {
  const url = new URL(value);
  return GOOGLE_MAPS_HOSTS.has(url.hostname) && url.pathname.startsWith("/maps");
}, "URL Google Maps attendue");

const ctaLink = z
  .string()
  .max(2048)
  .refine(
    (value) =>
      /^tel:\+?[0-9]{6,15}$/.test(value) ||
      /^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value) ||
      httpsUrl.safeParse(value).success,
    "lien tel:, mailto: ou https:// attendu",
  );

export const ARCHETYPES = [
  "artisanal-warm",
  "editorial-chic",
  "clinical-calm",
  "bold-craft",
  "modern-bistro",
] as const;
export type Archetype = (typeof ARCHETYPES)[number];

export const SECTION_VARIANTS = {
  header: ["minimal-sticky", "centered-editorial", "top-bar-status"],
  hero: ["split-image", "full-bleed-overlay", "compact-typographic"],
  catalog: ["price-list", "photo-cards", "service-pillars"],
  gallery: ["carousel-swipe", "masonry-grid", "before-after"],
  testimonials: ["carousel", "cards-grid", "single-highlight"],
  practical_info: ["standard"],
  flash_banner: ["strip"],
  faq: ["accordion", "list"],
  quote_request: ["standard"],
} as const;

const section = <T extends keyof typeof SECTION_VARIANTS>(type: T) =>
  z.strictObject({
    type: z.literal(type),
    variant: z.enum(SECTION_VARIANTS[type] as (typeof SECTION_VARIANTS)[T]),
  });

const sectionSchema = z.discriminatedUnion("type", [
  section("header"),
  section("hero"),
  section("catalog"),
  section("gallery"),
  section("testimonials"),
  section("practical_info"),
  section("flash_banner"),
  section("faq"),
  section("quote_request"),
]);

export const MAX_SECTIONS = 10;
export const MIN_GALLERY_PHOTOS = 3;
export const MIN_BEFORE_AFTER_PHOTOS = 4;
export const MIN_PHOTO_CARDS = 3;
export const MIN_FAQ_ITEMS = 3;
export const MAX_FAQ_ITEMS = 8;
export const MAX_BANNER_DAYS = 60;
export const MAX_QUOTE_SERVICES = 8;

/** Date calendaire `YYYY-MM-DD` valide (31 février refusé). */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const [y, m, d] = value.split("-").map(Number);
    const date = new Date(Date.UTC(y, m - 1, d));
    return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
  }, "date calendaire invalide");

/** Nombre de jours entre deux dates `YYYY-MM-DD` valides (b - a). */
export function daysBetween(a: string, b: string): number {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  return Math.round((Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86_400_000);
}

export const FLASH_BANNER_KINDS = ["info", "urgent", "closure"] as const;

export const flashBannerSchema = z
  .object({
    text: text(140),
    kind: z.enum(FLASH_BANNER_KINDS),
    startsOn: isoDate.nullish(),
    endsOn: isoDate,
  })
  .superRefine((banner, ctx) => {
    if (!banner.startsOn) return;
    const span = daysBetween(banner.startsOn, banner.endsOn);
    if (span < 0) ctx.addIssue({ code: "custom", message: "endsOn doit être postérieure ou égale à startsOn", path: ["endsOn"] });
    else if (span > MAX_BANNER_DAYS) {
      ctx.addIssue({ code: "custom", message: `le bandeau dure au plus ${MAX_BANNER_DAYS} jours`, path: ["endsOn"] });
    }
  });

export const faqItemSchema = z.object({ question: text(140), answer: text(500) });

export const quoteRequestSchema = z
  .strictObject({
    services: z
      .array(text(60).refine((v) => !/[\u0000-\u001f\u007f-\u009f]/.test(v), "caractères de contrôle interdits"))
      .max(MAX_QUOTE_SERVICES),
  })
  .refine((quote) => new Set(quote.services).size === quote.services.length, "prestations en double");

export const MAX_HIGHLIGHTS = 3;
const QUOTE_MARKS = /["«»“”„‟]/;

/** Extrait d'avis vérifié : 3 à 40 caractères, 5 mots au plus, sans guillemets. */
const highlightText = z
  .string()
  .trim()
  .min(3)
  .max(40)
  .refine((value) => value.split(/\s+/).length <= 5, "5 mots au plus")
  .refine((value) => !QUOTE_MARKS.test(value), "guillemets interdits");

export const highlightsSchema = z
  .array(highlightText)
  .max(MAX_HIGHLIGHTS)
  .refine((items) => new Set(items.map((item) => item.toLowerCase())).size === items.length, "extraits en double");

const siteConfigBase = z.object({
  theme: z.object({
    primaryColor: hexColor,
    secondaryColor: hexColor,
    fontStyle: z.enum(["modern", "classic", "bold"]),
  }),
  hero: z.object({
    headline: text(90),
    subheadline: text(200),
    ctaText: text(30),
    ctaLink,
    heroImage: httpsUrl,
    heroImageAlt: text(140).nullish(),
  }),
  socialProof: z.object({
    rating: z.number().min(0).max(5),
    reviewCount: z.number().int().min(0),
    featuredReviews: z.array(z.object({ author: text(80), text: text(600) })).max(6).default([]),
  }),
  servicesOrMenu: z
    .array(
      z.object({
        name: text(80),
        price: text(30).nullish(),
        description: text(240).nullish(),
        image: httpsUrl.nullish(),
      }),
    )
    .min(1)
    .max(30),
  gallery: z.array(z.object({ url: httpsUrl, alt: text(140) })).max(12).default([]),
  practicalInfo: z.object({
    hours: z.array(text(60)).min(1).max(14),
    address: text(200),
    googleMapsEmbedUrl,
  }),
  legal: z.object({
    companyName: text(160),
    siret: z.string().regex(/^[0-9]{14}$/),
    address: text(200),
    contact: z.union([z.string().regex(/^\+[1-9][0-9]{7,14}$/), z.email().max(254)]),
    publicationDirector: text(120).nullish(),
  }),
  // v2 (facultatif) : style, accent et ordre d'affichage. Absents = mise en page v1.
  archetype: z.enum(ARCHETYPES).nullish(),
  accentColor: hexColor.nullish(),
  sections: z.array(sectionSchema).min(1).max(MAX_SECTIONS).nullish(),
  // Composition de page « salon » (facultatif ; exige un archetype) et extraits d'avis vérifiés.
  composition: z.enum(COMPOSITIONS).nullish(),
  highlights: highlightsSchema.nullish(),
  // Bandeau d'annonce à durée limitée et FAQ (facultatifs).
  flashBanner: flashBannerSchema.nullish(),
  faq: z.array(faqItemSchema).max(MAX_FAQ_ITEMS).nullish(),
  // Demande de devis (facultatif) : liste des prestations proposées dans le formulaire.
  quoteRequest: quoteRequestSchema.nullish(),
  // Redirections 301 de l'ancien site (traitées par le proxy ; facultatif).
  redirects: redirectsSchema.nullish(),
  // Sous-pages (facultatif) : /avis. Une seule page par slug (vérifié dans superRefine).
  pages: z.array(subPageSchema).max(MAX_PAGES).nullish(),
  // Point focal des photos recadrées (facultatif ; tolérant : entrées invalides ignorées, max 45).
  focalPoints: z.unknown().transform(sanitizeFocalPoints).optional(),
});

/** Mêmes règles que `SiteConfig._check_sections` côté backend. */
export const siteConfigSchema = siteConfigBase.superRefine((config, ctx) => {
  if (config.pages) {
    const slugs = config.pages.map((page) => page.slug);
    if (new Set(slugs).size !== slugs.length) ctx.addIssue({ code: "custom", message: "pages : une seule page par slug", path: ["pages"] });
  }
  if (config.composition && !config.archetype) {
    ctx.addIssue({ code: "custom", message: "composition exige un archetype", path: ["composition"] });
  }
  const sections = config.sections;
  if (!sections) return;
  const fail = (message: string) => ctx.addIssue({ code: "custom", message, path: ["sections"] });

  const types = sections.map((s) => s.type);
  const duplicates = [...new Set(types.filter((t, i) => types.indexOf(t) !== i))];
  if (duplicates.length > 0) fail(`chaque type au plus une fois (doublon : ${duplicates.join(", ")})`);
  for (const required of ["hero", "catalog", "practical_info"] as const) {
    if (!types.includes(required)) fail(`la section « ${required} » est obligatoire`);
  }
  const offset = types[0] === "flash_banner" ? 1 : 0;
  if (types.includes("flash_banner")) {
    if (!config.flashBanner) fail("la section « flash_banner » exige un flashBanner");
    if (types[0] !== "flash_banner") fail("le flash_banner doit être en 1re position");
  }
  if (types.includes("header") && types[offset] !== "header") {
    fail("le header doit être en 1re position (après un éventuel flash_banner)");
  }
  if (types[offset + (types.includes("header") ? 1 : 0)] !== "hero") {
    fail("le hero doit venir juste après le header (ou en 1re position sans header)");
  }
  if (types.includes("faq") && (config.faq?.length ?? 0) < MIN_FAQ_ITEMS) {
    fail(`la FAQ exige au moins ${MIN_FAQ_ITEMS} questions`);
  }
  if (!config.archetype) fail("sections exige un archetype");
  if (types.includes("quote_request") && types.indexOf("quote_request") < types.indexOf("catalog")) {
    fail("la demande de devis doit venir après le catalogue");
  }

  const gallery = sections.find((s) => s.type === "gallery");
  if (gallery) {
    if (config.gallery.length < MIN_GALLERY_PHOTOS) fail(`la galerie exige au moins ${MIN_GALLERY_PHOTOS} photos`);
    if (gallery.variant === "before-after" && config.gallery.length < MIN_BEFORE_AFTER_PHOTOS) {
      fail(`la galerie « before-after » exige au moins ${MIN_BEFORE_AFTER_PHOTOS} photos`);
    }
  }
  if (types.includes("testimonials") && config.socialProof.featuredReviews.length === 0) {
    fail("les témoignages exigent au moins un avis dans featuredReviews");
  }
  const catalog = sections.find((s) => s.type === "catalog");
  if (catalog?.variant === "photo-cards") {
    const withImage = config.servicesOrMenu.filter((item) => item.image).length;
    if (withImage < MIN_PHOTO_CARDS) fail(`le catalogue « photo-cards » exige au moins ${MIN_PHOTO_CARDS} éléments avec image`);
  }
});

/**
 * Valide un site_config brut. Si seule la partie v2 (archetype, accentColor,
 * sections) est invalide alors que le v1 l'est, on retombe sur la mise en page v1
 * (journalisé) : un site ne doit jamais disparaître à cause d'une section.
 * Retourne null si même le v1 est invalide.
 */
export function parseSiteConfig(rawInput: unknown, label: string): SiteConfig | null {
  const full = siteConfigSchema.safeParse(rawInput);
  if (full.success) return full.data;
  let raw: unknown = rawInput;

  // Une page invalide ne doit jamais faire perdre le reste du site : on retire les pages invalides d'abord.
  if (typeof raw === "object" && raw !== null && "pages" in raw && raw.pages != null) {
    const cleaned = sanitizePages(raw.pages);
    const retry = siteConfigSchema.safeParse({ ...raw, pages: cleaned });
    if (retry.success) {
      console.error(`[site-template] pages invalides pour "${label}", pages ignorées`);
      return retry.data;
    }
    // Les replis suivants partent d'un config sans page invalide.
    raw = { ...raw, pages: cleaned };
  }

  // Une redirection invalide ne doit jamais faire perdre le reste (bandeau, FAQ, devis, mise en page).
  if (typeof raw === "object" && raw !== null && "redirects" in raw && raw.redirects != null) {
    const cleaned = sanitizeRedirects(raw.redirects);
    const retry = siteConfigSchema.safeParse({ ...raw, redirects: cleaned });
    if (retry.success) {
      console.error(`[site-template] redirections invalides pour "${label}", entrées ignorées`);
      return retry.data;
    }
  }

  // Une composition ou des extraits invalides ne font jamais perdre le reste : on les retire.
  if (typeof raw === "object" && raw !== null && ("composition" in raw || "highlights" in raw)) {
    const withoutHighlights: Record<string, unknown> = { ...raw };
    delete withoutHighlights.highlights;
    const withoutComposition: Record<string, unknown> = { ...raw };
    delete withoutComposition.composition;
    const withoutBoth: Record<string, unknown> = { ...withoutHighlights };
    delete withoutBoth.composition;
    for (const candidate of [withoutHighlights, withoutComposition, withoutBoth]) {
      const retry = siteConfigSchema.safeParse(candidate);
      if (retry.success) {
        console.error(`[site-template] composition ou extraits invalides pour "${label}", ignorés`);
        return retry.data;
      }
    }
  }

  if (typeof raw === "object" && raw !== null) {
    const v1Only: Record<string, unknown> = { ...raw };
    delete v1Only.archetype;
    delete v1Only.accentColor;
    delete v1Only.sections;
    delete v1Only.composition;
    delete v1Only.highlights;
    delete v1Only.flashBanner;
    delete v1Only.faq;
    delete v1Only.quoteRequest;
    delete v1Only.redirects;
    delete v1Only.pages;

    // 1er repli : seuls le bandeau, la FAQ et/ou le devis sont en cause, la mise en page v2 est conservée sans eux.
    const withoutExtras: Record<string, unknown> = { ...raw };
    delete withoutExtras.flashBanner;
    delete withoutExtras.faq;
    delete withoutExtras.quoteRequest;
    delete withoutExtras.redirects;
    delete withoutExtras.pages;
    if (Array.isArray(withoutExtras.sections)) {
      withoutExtras.sections = withoutExtras.sections.filter(
        (item: unknown) =>
          !(typeof item === "object" && item !== null && "type" in item && (item.type === "flash_banner" || item.type === "faq" || item.type === "quote_request")),
      );
    }
    const noExtras = siteConfigSchema.safeParse(withoutExtras);
    if (noExtras.success) {
      console.error(`[site-template] bandeau ou FAQ invalide pour "${label}", ignoré`, z.prettifyError(full.error));
      return noExtras.data;
    }

    const v1 = siteConfigSchema.safeParse(v1Only);
    if (v1.success) {
      console.error(`[site-template] mise en page v2 invalide pour "${label}", repli sur la v1`, z.prettifyError(full.error));
      return v1.data;
    }
  }
  console.error(`[site-template] site_config invalide pour "${label}"`, z.prettifyError(full.error));
  return null;
}

export type SiteConfig = z.infer<typeof siteConfigSchema>;
export type SectionDef = NonNullable<SiteConfig["sections"]>[number];

export const siteStatusSchema = z.enum(["GENERATED", "READY_TO_SEND", "TRIAL", "ACTIVE", "PAST_DUE"]);
export const sitePlanSchema = z.enum(["ESSENTIEL", "PREMIUM"]);
export type SitePlan = z.infer<typeof sitePlanSchema>;
export type SiteStatus = z.infer<typeof siteStatusSchema>;
