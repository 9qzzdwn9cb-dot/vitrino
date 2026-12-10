import "server-only";

import { env } from "@/lib/env";

/** Couleurs du thème sombre du QG (miroir de --background et --primary dans globals.css). */
export const PWA_BACKGROUND = "#0f1424";
export const PWA_ACCENT = "#f5b83d";

/** Monogramme : première lettre de la marque (jamais en dur). */
export function brandInitial(): string {
  return Array.from(env().BRAND_NAME.trim())[0]?.toUpperCase() ?? "V";
}
