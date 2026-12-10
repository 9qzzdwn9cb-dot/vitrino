import "server-only";

import { z } from "zod";

import { ARCHETYPES, COMPOSITIONS, SECTION_TYPES, SECTION_VARIANTS, type Layout, type LayoutFacts, type SectionType } from "@/lib/layout-rules";
import { readRedirects, type RedirectRow } from "@/lib/redirects-view";
import { parseFeatured, type FeaturedReview } from "@/lib/reviews-choice";
import { parseHours } from "@/lib/opening-hours";
import { BANNER_KINDS, type Banner, type FaqItem } from "@/lib/site-extras";
import { adminDb } from "@/lib/supabase/admin";

export type SiteLayoutInfo = {
  slug: string;
  /** null = site en mise en page v1 (ou illisible). */
  layout: Layout | null;
  facts: LayoutFacts;
  /** Bandeau et FAQ actuels du site_config (null / [] si absents ou illisibles). */
  flashBanner: Banner | null;
  faq: FaqItem[];
  /** Avis affichés (socialProof.featuredReviews), dans l'ordre ; [] si absents. */
  featuredReviews: FeaturedReview[];
  /** Module « demande de devis » : section présente dans la mise en page, et prestations proposées. */
  quote: { enabled: boolean; services: string[] };
  /** Redirections 301 de l'ancien site (lecture seule ; vide si absentes). */
  redirects: RedirectRow[];
  /** Pastille Ouvert/Fermé : null = horaires compris, sinon la ligne (ou le motif) qui bloque. */
  hoursIssue: string | null;
  /** Empreinte courte de ce qui change l'affichage du site : sert à recharger l'aperçu. */
  rev: string;
  /** Empreinte de tout le site_config (textes, photos, restauration) : recharge l'aperçu partagé, sans réinitialiser les éditeurs. */
  previewRev: string;
};

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {});

const layoutSchema = z.object({
  archetype: z.enum(ARCHETYPES),
  accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).nullish(),
  composition: z.enum(COMPOSITIONS).nullish(),
  sections: z
    .array(
      z.object({
        type: z.enum(SECTION_TYPES as [SectionType, ...SectionType[]]),
        variant: z.string().refine((v) => Object.values(SECTION_VARIANTS).some((list) => (list as readonly string[]).includes(v))),
      }),
    )
    .min(1),
});

const bannerSchema = z.object({
  text: z.string(),
  kind: z.enum(BANNER_KINDS),
  startsOn: z.string().nullish(),
  endsOn: z.string(),
});
const faqSchema = z.array(z.object({ question: z.string(), answer: z.string() }));

function shortHash(value: string): string {
  let h = 5381;
  for (let i = 0; i < value.length; i++) h = ((h << 5) + h + value.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Lecture serveur tolérante : un site_config absent ou illisible donne `null`, jamais une erreur. */
export async function getSiteLayout(businessId: string): Promise<SiteLayoutInfo | null> {
  const { data, error } = await adminDb().from("businesses").select("slug, site_config").eq("id", businessId).maybeSingle();
  if (error || !data) return null;
  const config = obj(data.site_config);
  if (Object.keys(config).length === 0) return null;

  const bannerParsed = bannerSchema.safeParse(config.flashBanner);
  const flashBanner: Banner | null = bannerParsed.success
    ? { text: bannerParsed.data.text, kind: bannerParsed.data.kind, startsOn: bannerParsed.data.startsOn ?? null, endsOn: bannerParsed.data.endsOn }
    : null;
  const faqParsed = faqSchema.safeParse(config.faq);
  const faq: FaqItem[] = faqParsed.success ? faqParsed.data : [];

  const featuredReviews = parseFeatured(config);

  const servicesParsed = z.array(z.string()).safeParse(obj(config.quoteRequest).services);
  const quoteServices = servicesParsed.success ? servicesParsed.data : [];

  const facts: LayoutFacts = {
    galleryCount: arr(config.gallery).length,
    itemsWithImage: arr(config.servicesOrMenu).filter((item) => !!obj(item).image).length,
    reviewCount: arr(obj(config.socialProof).featuredReviews).length,
    hasFlashBanner: flashBanner !== null,
    faqCount: faq.length,
  };
  const parsed = layoutSchema.safeParse(config);
  const quoteEnabled = parsed.success && parsed.data.sections.some((s) => s.type === "quote_request");
  const hoursLines = z.array(z.string()).safeParse(obj(config.practicalInfo).hours);
  const hours = parseHours(hoursLines.success ? hoursLines.data : []);
  return {
    slug: data.slug as string,
    hoursIssue: hours.ok ? null : hours.badLine,
    facts,
    flashBanner,
    faq,
    featuredReviews,
    redirects: readRedirects(config.redirects),
    quote: { enabled: quoteEnabled, services: quoteServices },
    rev: shortHash(JSON.stringify([config.archetype, config.accentColor, config.composition ?? null, config.sections, flashBanner, faq, config.quoteRequest, featuredReviews])),
    previewRev: shortHash(JSON.stringify(config)),
    layout: parsed.success
      ? { archetype: parsed.data.archetype, accentColor: parsed.data.accentColor ?? null, composition: parsed.data.composition ?? null, sections: parsed.data.sections }
      : null,
  };
}
