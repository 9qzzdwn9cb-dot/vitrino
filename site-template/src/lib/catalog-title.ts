import { schemaOrgType } from "./schema-type.ts";

/** Titre de la section catalogue selon le métier (`businesses.niche`). Module pur. */
const TITLES: Readonly<Record<string, string>> = {
  Bakery: "Nos pains et pâtisseries",
  Florist: "Nos créations",
  Restaurant: "La carte",
  CafeOrCoffeeShop: "La carte",
  BarOrPub: "La carte",
  MedicalBusiness: "Nos soins",
  Plumber: "Nos services",
  Electrician: "Nos services",
  HousePainter: "Nos services",
  Locksmith: "Nos services",
  RoofingContractor: "Nos services",
  HomeAndConstructionBusiness: "Nos services",
};

export const DEFAULT_CATALOG_TITLE = "Nos prestations";

export function catalogTitle(niche: string | null): string {
  return TITLES[schemaOrgType(niche)] ?? DEFAULT_CATALOG_TITLE;
}

/** Libellé court du lien de menu vers le catalogue (même logique que le titre). */
const NAV_LABELS: Readonly<Record<string, string>> = {
  "Nos pains et pâtisseries": "Produits",
  "Nos créations": "Créations",
  "La carte": "La carte",
  "Nos soins": "Soins",
  "Nos services": "Services",
};

export function catalogNavLabel(niche: string | null): string {
  return NAV_LABELS[catalogTitle(niche)] ?? "Prestations";
}
