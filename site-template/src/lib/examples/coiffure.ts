import type { ExampleDef } from "./build";

/**
 * Exemple fictif : salon de coiffure, composition « salon-quartier ».
 * Aucun avis, aucune note, aucun extrait d'avis : rien d'inventé présenté comme réel.
 * Photo : `public/exemples/coiffure-1.webp` (photo libre, licence Unsplash).
 * Quand 3 photos ou plus existeront (coiffure-2.webp…), les ajouter à `gallery`.
 * Téléphone : plage 01 99 00 xx xx, réservée à la fiction par l'ARCEP. Adresse et SIRET manifestement fictifs.
 */
// Photo libre (licence Unsplash, usage commercial autorisé) : unsplash.com, photo-1626383137804-ff908d2753a2.
const HERO_PHOTO = "/exemples/coiffure-1.webp";

export const coiffure: ExampleDef = {
  slug: "coiffure",
  name: "Salon Mirabelle",
  niche: "coiffure",
  config: {
    theme: { primaryColor: "#B4476B", secondaryColor: "#FBEFF3", fontStyle: "modern" },
    hero: {
      headline: "Coiffure pour toute la famille",
      subheadline: "Coupe, couleur et coiffage, du mardi au samedi.",
      ctaText: "Appeler",
      ctaLink: "tel:+33199000000",
      heroImage: HERO_PHOTO,
      heroImageAlt: "Intérieur d'un salon de coiffure : fauteuils noirs face aux miroirs, grandes fenêtres",
    },
    socialProof: { rating: 0, reviewCount: 0, featuredReviews: [] },
    servicesOrMenu: [
      { name: "Coupe femme", description: "Shampoing, coupe et coiffage." },
      { name: "Coupe homme", description: "Coupe aux ciseaux ou à la tondeuse." },
      { name: "Couleur", description: "Couleur unie ou balayage." },
      { name: "Brushing", description: "Pour une journée ordinaire ou une occasion." },
      { name: "Chignon", description: "Coiffure attachée, sur rendez-vous." },
    ],
    gallery: [],
    practicalInfo: {
      hours: ["Mar–Ven : 9h00 – 19h00", "Sam : 9h00 – 17h00", "Dim–Lun : Fermé"],
      address: "12 rue des Lilas, 00000 Exempleville",
      googleMapsEmbedUrl: "https://www.google.com/maps/embed?pb=exemple-fictif",
    },
    legal: {
      companyName: "Salon Mirabelle (exemple fictif)",
      siret: "00000000000000",
      address: "12 rue des Lilas, 00000 Exempleville",
      contact: "+33199000000",
    },
    archetype: "editorial-chic",
    accentColor: "#B4476B",
    composition: "salon-quartier",
  },
};
