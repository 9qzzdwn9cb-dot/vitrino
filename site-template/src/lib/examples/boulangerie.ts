import type { ExampleDef } from "./build";

/**
 * Exemple fictif : boulangerie, composition « boulangerie-mie ».
 * Aucun avis, aucune note, aucun extrait d'avis : rien d'inventé présenté comme réel.
 * Photos : `public/exemples/boulangerie-1.webp` (couverture), `boulangerie-2.webp` (à côté des produits). La bande
 * « La boutique » demande 2 photos dans `gallery` (candidate : Unsplash photo-1763207291707-e2cf471ed72b, croissants).
 * Téléphone : plage 01 99 00 xx xx, réservée à la fiction par l'ARCEP. Adresse et SIRET manifestement fictifs.
 */
// Photos libres (licence Unsplash, usage commercial autorisé) : photo-1711672284661-bd70e38f31b2 (comptoir),
// photo-1534620808146-d33bb39128b2 (pain tranché).
const HERO_PHOTO = "/exemples/boulangerie-1.webp";
const PRODUCTS_PHOTO = "/exemples/boulangerie-2.webp";

export const boulangerie: ExampleDef = {
  slug: "boulangerie",
  name: "Boulangerie du Pré",
  niche: "boulangerie",
  config: {
    theme: { primaryColor: "#9A5B1F", secondaryColor: "#FAF1E4", fontStyle: "modern" },
    hero: {
      headline: "Pains, viennoiseries et pâtisseries du jour",
      subheadline: "Une boulangerie de quartier, ouverte tous les jours sauf le lundi.",
      ctaText: "Appeler",
      ctaLink: "tel:+33199000000",
      heroImage: HERO_PHOTO,
      heroImageAlt: "Comptoir d'une boulangerie : pains dorés en vitrine, étagères de pains derrière",
    },
    socialProof: { rating: 0, reviewCount: 0, featuredReviews: [] },
    servicesOrMenu: [
      { name: "Baguette tradition", description: "La baguette du quotidien." },
      { name: "Pain de campagne", description: "Pain rustique, à la croûte épaisse.", image: PRODUCTS_PHOTO },
      { name: "Croissant", description: "Au beurre, croustillant." },
      { name: "Pain au chocolat", description: "Pour le petit-déjeuner ou le goûter." },
      { name: "Tarte aux fruits", description: "Selon la saison." },
      { name: "Éclair", description: "Café, chocolat ou vanille." },
    ],
    gallery: [],
    practicalInfo: {
      hours: ["Mar–Sam : 7h00 – 19h30", "Dim : 7h00 – 13h00", "Lun : Fermé"],
      address: "12 rue des Lilas, 00000 Exempleville",
      googleMapsEmbedUrl: "https://www.google.com/maps/embed?pb=exemple-fictif",
    },
    legal: {
      companyName: "Boulangerie du Pré (exemple fictif)",
      siret: "00000000000000",
      address: "12 rue des Lilas, 00000 Exempleville",
      contact: "+33199000000",
    },
    archetype: "artisanal-warm",
    accentColor: "#9A5B1F",
    composition: "boulangerie-mie",
  },
};
