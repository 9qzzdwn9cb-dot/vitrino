/**
 * Règles de mise en page v2 : miroir EXACT des règles `superRefine` de
 * `site-template/src/lib/site-config.ts` (et de `SiteConfig._check_sections` côté backend).
 * Fonctions pures, sans accès base : utilisées pour griser les options dans l'éditeur
 * ET pour valider avant l'envoi au backend. Si le contrat change, changer les trois en même temps.
 */

export const ARCHETYPES = ["artisanal-warm", "editorial-chic", "clinical-calm", "bold-craft", "modern-bistro"] as const;
export type Archetype = (typeof ARCHETYPES)[number];

export const ARCHETYPE_LABELS: Record<Archetype, string> = {
  "artisanal-warm": "Artisanal chaleureux",
  "editorial-chic": "Éditorial chic",
  "clinical-calm": "Calme médical",
  "bold-craft": "Artisan affirmé",
  "modern-bistro": "Bistro moderne",
};

/** Modèles de page conçus (coiffeurs, boulangeries) : remplacent les sections de la page d'accueil. null = modules. */
export const COMPOSITIONS = ["salon-nuancier", "salon-quartier", "boulangerie-ardoise", "boulangerie-mie"] as const;
export type Composition = (typeof COMPOSITIONS)[number];
export const COMPOSITION_LABELS: Record<Composition, string> = {
  "salon-nuancier": "Nuancier (coiffure)",
  "salon-quartier": "Le salon d'à côté (coiffure)",
  "boulangerie-ardoise": "L'ardoise (boulangerie)",
  "boulangerie-mie": "La mie (boulangerie)",
};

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

export type SectionType = keyof typeof SECTION_VARIANTS;
export const SECTION_TYPES = Object.keys(SECTION_VARIANTS) as SectionType[];

export type LayoutSection = { type: SectionType; variant: string };
export type Layout = { archetype: Archetype; accentColor: string | null; composition: Composition | null; sections: LayoutSection[] };

/** Données du site dont dépendent les règles. */
export type LayoutFacts = {
  galleryCount: number;
  itemsWithImage: number;
  reviewCount: number;
  /** Le site a un bandeau d'annonce (flashBanner non nul). */
  hasFlashBanner: boolean;
  /** Nombre de questions de la FAQ. */
  faqCount: number;
};

export const MAX_SECTIONS = 10;
export const MIN_GALLERY_PHOTOS = 3;
export const MIN_BEFORE_AFTER_PHOTOS = 4;
export const MIN_PHOTO_CARDS = 3;
export const MIN_FAQ_ITEMS = 3;
export const REQUIRED_TYPES: readonly SectionType[] = ["hero", "catalog", "practical_info"];
/** Seules ces sections peuvent être masquées. */
export const OPTIONAL_TYPES: readonly SectionType[] = ["flash_banner", "header", "gallery", "testimonials", "faq", "quote_request"];

export const SECTION_LABELS: Record<SectionType, string> = {
  header: "En-tête",
  hero: "Accroche principale",
  catalog: "Catalogue",
  gallery: "Galerie",
  testimonials: "Avis clients",
  practical_info: "Infos pratiques",
  flash_banner: "Bandeau",
  faq: "FAQ",
  quote_request: "Demande de devis",
};

export const VARIANT_LABELS: Record<string, string> = {
  "minimal-sticky": "Minimal fixe",
  "centered-editorial": "Centré éditorial",
  "top-bar-status": "Barre d'état en haut",
  "split-image": "Image à côté",
  "full-bleed-overlay": "Plein écran avec texte",
  "compact-typographic": "Compact typographique",
  "price-list": "Liste de prix",
  "photo-cards": "Cartes photo",
  "service-pillars": "Piliers de services",
  "carousel-swipe": "Carrousel",
  "masonry-grid": "Mosaïque",
  "before-after": "Avant / après",
  carousel: "Carrousel",
  "cards-grid": "Grille de cartes",
  "single-highlight": "Avis mis en avant",
  standard: "Standard",
  strip: "Bande en haut de page",
  accordion: "Accordéon",
  list: "Liste",
};

/** Raison pour laquelle un type de section ne peut pas être présent (null = possible). */
export function sectionBlockedReason(type: SectionType, facts: LayoutFacts): string | null {
  if (type === "gallery" && facts.galleryCount < MIN_GALLERY_PHOTOS) {
    return `Galerie indisponible : ${MIN_GALLERY_PHOTOS} photos minimum (${facts.galleryCount} actuellement).`;
  }
  if (type === "testimonials" && facts.reviewCount === 0) {
    return "Avis indisponibles : aucun avis cité sur ce site.";
  }
  if (type === "flash_banner" && !facts.hasFlashBanner) {
    return "Créez d'abord un bandeau.";
  }
  if (type === "faq" && facts.faqCount < MIN_FAQ_ITEMS) {
    return `FAQ indisponible : ${MIN_FAQ_ITEMS} questions minimum (${facts.faqCount} actuellement).`;
  }
  return null;
}

/** Raison pour laquelle une variante est impossible (null = possible). */
export function variantBlockedReason(type: SectionType, variant: string, facts: LayoutFacts): string | null {
  if (type === "gallery" && variant === "before-after" && facts.galleryCount < MIN_BEFORE_AFTER_PHOTOS) {
    return `« Avant / après » exige ${MIN_BEFORE_AFTER_PHOTOS} photos minimum (${facts.galleryCount} actuellement).`;
  }
  if (type === "catalog" && variant === "photo-cards" && facts.itemsWithImage < MIN_PHOTO_CARDS) {
    return `« Cartes photo » exige ${MIN_PHOTO_CARDS} prestations avec photo minimum (${facts.itemsWithImage} actuellement).`;
  }
  return null;
}

/** Messages d'erreur (vide = valide). Mêmes règles que le superRefine du template. */
export function validateLayout(layout: Layout, facts: LayoutFacts): string[] {
  const errors: string[] = [];
  const { sections } = layout;
  if (sections.length < 1 || sections.length > MAX_SECTIONS) errors.push(`Entre 1 et ${MAX_SECTIONS} sections.`);

  const types = sections.map((s) => s.type);
  const duplicates = [...new Set(types.filter((t, i) => types.indexOf(t) !== i))];
  if (duplicates.length > 0) errors.push(`Chaque section au plus une fois (doublon : ${duplicates.map((t) => SECTION_LABELS[t]).join(", ")}).`);
  for (const required of REQUIRED_TYPES) {
    if (!types.includes(required)) errors.push(`La section « ${SECTION_LABELS[required]} » est obligatoire.`);
  }
  const offset = types[0] === "flash_banner" ? 1 : 0;
  if (types.includes("flash_banner") && types[0] !== "flash_banner") errors.push("Le bandeau doit être en 1re position.");
  if (types.includes("header") && types[offset] !== "header") {
    errors.push("L'en-tête doit être en 1re position (après un éventuel bandeau).");
  }
  if (types.includes("quote_request") && types.indexOf("quote_request") < types.indexOf("catalog")) {
    errors.push("La demande de devis doit venir après le catalogue.");
  }
  if (types[offset + (types.includes("header") ? 1 : 0)] !== "hero") {
    errors.push("Le bandeau d'accueil doit venir juste après l'en-tête (ou en 1re position sans en-tête, ou après le bandeau).");
  }
  for (const s of sections) {
    if (!(SECTION_VARIANTS[s.type] as readonly string[]).includes(s.variant)) {
      errors.push(`Variante inconnue pour « ${SECTION_LABELS[s.type]} ».`);
    }
  }

  const gallery = sections.find((s) => s.type === "gallery");
  if (gallery) {
    const reason = sectionBlockedReason("gallery", facts) ?? variantBlockedReason("gallery", gallery.variant, facts);
    if (reason) errors.push(reason);
  }
  for (const type of ["testimonials", "flash_banner", "faq"] as const) {
    if (!types.includes(type)) continue;
    const reason = sectionBlockedReason(type, facts);
    if (reason) errors.push(reason);
  }
  const catalog = sections.find((s) => s.type === "catalog");
  if (catalog) {
    const reason = variantBlockedReason("catalog", catalog.variant, facts);
    if (reason) errors.push(reason);
  }
  return errors;
}

/** Mise en page proposée au passage en v2. */
export function defaultLayout(facts: LayoutFacts): Layout {
  const sections: LayoutSection[] = [
    { type: "hero", variant: "split-image" },
    { type: "catalog", variant: "price-list" },
  ];
  if (facts.galleryCount >= MIN_GALLERY_PHOTOS) sections.push({ type: "gallery", variant: "masonry-grid" });
  if (facts.reviewCount > 0) sections.push({ type: "testimonials", variant: "cards-grid" });
  sections.push({ type: "practical_info", variant: "standard" });
  return { archetype: "artisanal-warm", accentColor: null, composition: null, sections };
}
