import {
  MIN_BEFORE_AFTER_PHOTOS,
  MIN_FAQ_ITEMS,
  MIN_GALLERY_PHOTOS,
  MIN_PHOTO_CARDS,
  type Archetype,
  type SectionDef,
  type SiteConfig,
} from "@/lib/site-config";

export type Layout = { kind: "v1" } | { kind: "v2"; archetype: Archetype; accent: string; sections: SectionDef[] };

type VariantOf<T extends SectionDef["type"]> = Extract<SectionDef, { type: T }>["variant"];

/** Variantes choisies (toutes facultatives) pour construire une liste de sections. */
export type VariantPicks = {
  header?: VariantOf<"header">;
  hero?: VariantOf<"hero">;
  catalog?: VariantOf<"catalog">;
  gallery?: VariantOf<"gallery">;
  testimonials?: VariantOf<"testimonials">;
  /** Ajoute la FAQ (si la config en contient assez) avec cette variante. */
  faq?: VariantOf<"faq">;
  /** Ajoute la demande de devis (après le catalogue). */
  quote?: boolean;
  /** Ajoute la bande d'annonce (si la config a un flashBanner). */
  banner?: boolean;
};

/** Variantes qui vont bien avec chaque archétype (utilisées sans `sections`). */
export const PREFERRED_VARIANTS: Record<Archetype, Required<Pick<VariantPicks, "header" | "hero" | "catalog" | "gallery" | "testimonials">>> = {
  "artisanal-warm": {
    header: "minimal-sticky",
    hero: "split-image",
    catalog: "photo-cards",
    gallery: "masonry-grid",
    testimonials: "cards-grid",
  },
  "editorial-chic": {
    header: "centered-editorial",
    hero: "full-bleed-overlay",
    catalog: "price-list",
    gallery: "carousel-swipe",
    testimonials: "single-highlight",
  },
  "clinical-calm": {
    header: "top-bar-status",
    hero: "split-image",
    catalog: "service-pillars",
    gallery: "masonry-grid",
    testimonials: "cards-grid",
  },
  "bold-craft": {
    header: "minimal-sticky",
    hero: "compact-typographic",
    catalog: "service-pillars",
    gallery: "before-after",
    testimonials: "carousel",
  },
  "modern-bistro": {
    header: "top-bar-status",
    hero: "full-bleed-overlay",
    catalog: "price-list",
    gallery: "carousel-swipe",
    testimonials: "carousel",
  },
};

/**
 * Construit une liste de sections VALIDE (mêmes règles que le schéma) pour une config :
 * variantes demandées, sinon préférées par l'archétype, avec repli si le contenu manque
 * de photos/avis. Avec plus de 80 avis, les témoignages passent juste après le hero.
 */
export function buildSections(config: SiteConfig, archetype: Archetype, picks: VariantPicks = {}): SectionDef[] {
  const preferred = PREFERRED_VARIANTS[archetype];
  const photos = config.gallery.length;
  const withImage = config.servicesOrMenu.filter((item) => item.image).length;

  let catalog = picks.catalog ?? preferred.catalog;
  if (catalog === "photo-cards" && withImage < MIN_PHOTO_CARDS) catalog = "price-list";

  let gallery = picks.gallery ?? preferred.gallery;
  if (gallery === "before-after" && photos < MIN_BEFORE_AFTER_PHOTOS) gallery = "carousel-swipe";

  const gallerySection: SectionDef[] = photos >= MIN_GALLERY_PHOTOS ? [{ type: "gallery", variant: gallery }] : [];
  const testimonialsSection: SectionDef[] =
    config.socialProof.featuredReviews.length > 0
      ? [{ type: "testimonials", variant: picks.testimonials ?? preferred.testimonials }]
      : [];
  const testimonialsFirst = config.socialProof.reviewCount > 80;

  const faqSection: SectionDef[] =
    picks.faq && (config.faq?.length ?? 0) >= MIN_FAQ_ITEMS ? [{ type: "faq", variant: picks.faq }] : [];
  const quoteSection: SectionDef[] = picks.quote ? [{ type: "quote_request", variant: "standard" }] : [];
  const bannerSection: SectionDef[] = picks.banner && config.flashBanner ? [{ type: "flash_banner", variant: "strip" }] : [];

  return [
    ...bannerSection,
    { type: "header", variant: picks.header ?? preferred.header },
    { type: "hero", variant: picks.hero ?? preferred.hero },
    ...(testimonialsFirst ? testimonialsSection : []),
    { type: "catalog", variant: catalog },
    ...gallerySection,
    ...(testimonialsFirst ? [] : testimonialsSection),
    ...quoteSection,
    ...faqSection,
    { type: "practical_info", variant: "standard" },
  ];
}

/** Mise en page effective : v1 tant qu'il n'y a pas d'archétype (rendu historique inchangé). */
export function resolveLayout(config: SiteConfig): Layout {
  if (!config.archetype) return { kind: "v1" };
  return {
    kind: "v2",
    archetype: config.archetype,
    accent: config.accentColor ?? config.theme.primaryColor,
    sections: config.sections ?? buildSections(config, config.archetype),
  };
}
