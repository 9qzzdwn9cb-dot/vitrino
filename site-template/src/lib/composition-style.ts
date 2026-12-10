import type { CSSProperties } from "react";

import { archetypeStyle, ensureContrast } from "@/lib/archetypes";
import { mixHex, type Composition } from "@/lib/compositions";
import type { Archetype } from "@/lib/site-config";
import { readableTextOn } from "@/lib/theme";

type Palette = {
  headingFont: string;
  bodyFont: string;
  headingWeight: number;
  headingTracking: string;
  headingLeading: number;
  /** Part d'accent dans la teinte claire (le reste est du blanc). */
  blushRatio: number;
  /** Couleur avec laquelle l'accent est mélangé pour la teinte claire. */
  blushBase: string;
  page: string;
  ink: string;
  muted: string;
  surface: string;
  line: string;
  radius: string;
  radiusLg: string;
  radiusButton: string;
  okBackground: string;
};

const PALETTES: Record<Composition, Palette> = {
  // Carrelage de salon, froid et clair.
  "salon-nuancier": {
    headingFont: "var(--font-bricolage)",
    bodyFont: "var(--font-bricolage)",
    headingWeight: 800,
    headingTracking: "-0.035em",
    headingLeading: 1.05,
    blushRatio: 0.1,
    blushBase: "#ffffff",
    page: "#EDF0F3",
    ink: "#1C2127",
    muted: "#59626D",
    surface: "#E2E7EC",
    line: "#CDD3DA",
    radius: "14px",
    radiusLg: "14px",
    radiusButton: "999px",
    okBackground: "#EDF0F3",
  },
  // Blanc, ardoise, teinte claire de l'accent.
  "salon-quartier": {
    headingFont: "var(--font-schibsted)",
    bodyFont: "var(--font-schibsted)",
    headingWeight: 800,
    headingTracking: "-0.035em",
    headingLeading: 1.05,
    blushRatio: 0.1,
    blushBase: "#ffffff",
    page: "#FFFFFF",
    ink: "#17202A",
    muted: "#5B6570",
    surface: "#F3F4F6",
    line: "#E4E6EA",
    radius: "16px",
    radiusLg: "18px",
    radiusButton: "14px",
    okBackground: "#EAF4EE",
  },
  // Boulangerie « L'ardoise » : blanc, tableau en feutrine, Archivo gras.
  "boulangerie-ardoise": {
    headingFont: "var(--font-archivo)",
    bodyFont: "var(--font-archivo)",
    headingWeight: 800,
    headingTracking: "-0.03em",
    headingLeading: 1.05,
    blushRatio: 0.1,
    blushBase: "#ffffff",
    page: "#FFFFFF",
    ink: "#1E1B19",
    muted: "#625C57",
    surface: "#F7F4F1",
    line: "#E7E2DD",
    radius: "10px",
    radiusLg: "12px",
    radiusButton: "12px",
    okBackground: "#EAF4EE",
  },
  // Boulangerie « La mie » : papier chaud, Young Serif, bande ardoise.
  "boulangerie-mie": {
    headingFont: "var(--font-young-serif)",
    bodyFont: "var(--font-archivo)",
    headingWeight: 400,
    headingTracking: "-0.01em",
    headingLeading: 1.05,
    blushRatio: 0.12,
    blushBase: "#FBF6F3",
    page: "#FBF6F3",
    ink: "#2A2522",
    muted: "#6B625D",
    surface: "#F4EBE6",
    line: "#E6D8D1",
    radius: "4px",
    radiusLg: "4px",
    radiusButton: "999px",
    okBackground: "#EAF4EE",
  },
};

/**
 * Variables CSS d'un site en composition « salon » : les jetons de l'archétype sont remplacés par la
 * palette de la composition (le pied de page, la FAQ et le bouton collant les héritent), et l'accent
 * est assombri jusqu'à 4,5:1 contre le fond ET contre la teinte claire.
 */
export function compositionStyle(composition: Composition, archetype: Archetype, accent: string): CSSProperties {
  const p = PALETTES[composition];
  const onPage = ensureContrast(accent, p.page, 4.5);
  const blush = mixHex(onPage, p.blushBase, p.blushRatio);
  const ink = ensureContrast(onPage, blush, 4.5);
  return {
    ...archetypeStyle(archetype, ink),
    "--heading-font": p.headingFont,
    "--a-body-font": p.bodyFont,
    "--a-heading-weight": p.headingWeight,
    "--a-heading-tracking": p.headingTracking,
    "--a-heading-transform": "none",
    "--a-heading-leading": p.headingLeading,
    "--a-page": p.page,
    "--a-ink": p.ink,
    "--a-muted": p.muted,
    "--a-surface": p.surface,
    "--a-line": p.line,
    "--a-space": "3.5rem",
    "--a-gap": "1rem",
    "--a-radius": p.radius,
    "--a-radius-lg": p.radiusLg,
    "--a-radius-button": p.radiusButton,
    "--c-accent": ink,
    "--c-accent-contrast": readableTextOn(ink),
    "--c-blush": blush,
    "--c-ok": "#1E7348",
    "--c-ok-bg": p.okBackground,
  } as CSSProperties;
}
