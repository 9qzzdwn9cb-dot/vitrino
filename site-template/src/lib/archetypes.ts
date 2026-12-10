import type { CSSProperties } from "react";

import type { Archetype } from "@/lib/site-config";
import { contrastRatio, luminance, readableTextOn } from "@/lib/theme";

/**
 * Archétypes v2 : chacun est un jeu de tokens CSS complet (polices, espacements,
 * rayons, surfaces, contraste). Les composants v2 ne lisent que ces variables
 * (cf. globals.css : classes bg-page, text-ink, text-muted, bg-surface, border-line,
 * text-brand-text, rounded-a, a-heading).
 *
 * Toutes les paires texte/fond ci-dessous respectent WCAG AA (>= 4,5:1), vérifié
 * par `npm run check:contrast`-équivalent (cf. rapport d'étape). Les polices sont
 * déclarées dans app/layout.tsx (next/font, auto-hébergées).
 */
export type ArchetypeTokens = {
  label: string;
  /** Police des titres / du texte : variables next/font posées sur <html>. */
  headingFont: string;
  bodyFont: string;
  headingWeight: number;
  headingTracking: string;
  headingTransform: "none" | "uppercase";
  headingLeading: number;
  /** Surfaces et textes. */
  page: string;
  ink: string;
  muted: string;
  surface: string;
  line: string;
  /** Espacement vertical entre sections / entre cartes. */
  space: string;
  gap: string;
  /** Rayons : éléments (images, cartes) et boutons. */
  radius: string;
  radiusLg: string;
  radiusButton: string;
};

export const ARCHETYPE_TOKENS: Record<Archetype, ArchetypeTokens> = {
  // Fraunces + Nunito Sans : chaleur, arrondis, crème.
  "artisanal-warm": {
    label: "Artisanal chaleureux",
    headingFont: "var(--font-fraunces)",
    bodyFont: "var(--font-nunito)",
    headingWeight: 700,
    headingTracking: "-0.01em",
    headingTransform: "none",
    headingLeading: 1.15,
    page: "#FBF6EE",
    ink: "#2B1D14",
    muted: "#5E4B3C",
    surface: "#F2E7D6",
    line: "#E2D3BC",
    space: "3.5rem",
    gap: "1.25rem",
    radius: "1rem",
    radiusLg: "1.5rem",
    radiusButton: "9999px",
  },
  // Cormorant Garamond + Inter : éditorial, aéré, angles droits.
  "editorial-chic": {
    label: "Éditorial chic",
    headingFont: "var(--font-cormorant)",
    bodyFont: "var(--font-modern)",
    headingWeight: 600,
    headingTracking: "0.005em",
    headingTransform: "none",
    headingLeading: 1.1,
    page: "#FAF8F5",
    ink: "#1A1A1A",
    muted: "#55524E",
    surface: "#EFEAE3",
    line: "#DDD6CC",
    space: "5rem",
    gap: "1.75rem",
    radius: "0.125rem",
    radiusLg: "0.25rem",
    radiusButton: "0.125rem",
  },
  // Inter seule : palette froide, sobre.
  "clinical-calm": {
    label: "Clinique apaisant",
    headingFont: "var(--font-modern)",
    bodyFont: "var(--font-modern)",
    headingWeight: 600,
    headingTracking: "-0.015em",
    headingTransform: "none",
    headingLeading: 1.2,
    page: "#F6FAFC",
    ink: "#0F2A3A",
    muted: "#47606F",
    surface: "#E4EFF5",
    line: "#CFE0EA",
    space: "3.5rem",
    gap: "1rem",
    radius: "0.75rem",
    radiusLg: "1rem",
    radiusButton: "0.75rem",
  },
  // Archivo Black + Inter : massif, majuscules, contrasté.
  "bold-craft": {
    label: "Artisan affirmé",
    headingFont: "var(--font-archivo-black)",
    bodyFont: "var(--font-modern)",
    headingWeight: 400,
    headingTracking: "0.01em",
    headingTransform: "uppercase",
    headingLeading: 1.05,
    page: "#F3F0E8",
    ink: "#141414",
    muted: "#444037",
    surface: "#E6E1D3",
    line: "#141414",
    space: "3rem",
    gap: "1rem",
    radius: "0.25rem",
    radiusLg: "0.375rem",
    radiusButton: "0.25rem",
  },
  // Bebas Neue + DM Sans : bistro, fond sombre.
  "modern-bistro": {
    label: "Bistro moderne",
    headingFont: "var(--font-bebas)",
    bodyFont: "var(--font-dm-sans)",
    headingWeight: 400,
    headingTracking: "0.04em",
    headingTransform: "uppercase",
    headingLeading: 1.05,
    page: "#14110F",
    ink: "#F5EFE6",
    muted: "#CBC1B3",
    surface: "#211C19",
    line: "#3A332E",
    space: "4rem",
    gap: "1.25rem",
    radius: "0.5rem",
    radiusLg: "0.75rem",
    radiusButton: "0.5rem",
  },
};

/** Éclaircit/assombrit `color` vers le texte jusqu'à atteindre `min` de contraste sur `background`. */
export function ensureContrast(color: string, background: string, min: number): string {
  if (contrastRatio(luminance(color), luminance(background)) >= min) return color;
  const target = luminance(background) > 0.4 ? 0 : 255;
  const channels = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  for (let step = 1; step <= 20; step++) {
    const t = step / 20;
    const mixed = channels.map((c) => Math.round(c + (target - c) * t));
    const hex = `#${mixed.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
    if (contrastRatio(luminance(hex), luminance(background)) >= min) return hex;
  }
  return target === 0 ? "#000000" : "#ffffff";
}

/** Couleur d'accent utilisable comme TEXTE (liens, prix) : AA sur le fond et sur les surfaces. */
export function accentTextColor(archetype: Archetype, accent: string): string {
  const tokens = ARCHETYPE_TOKENS[archetype];
  return ensureContrast(ensureContrast(accent, tokens.page, 4.5), tokens.surface, 4.5);
}

/** Variables CSS à poser sur le conteneur du site (remplace themeStyle en v2). */
export function archetypeStyle(archetype: Archetype, accent: string): CSSProperties {
  const t = ARCHETYPE_TOKENS[archetype];
  return {
    "--brand": accent,
    "--brand-contrast": readableTextOn(accent),
    "--a-accent-text": accentTextColor(archetype, accent),
    "--heading-font": t.headingFont,
    "--a-body-font": t.bodyFont,
    "--a-heading-weight": t.headingWeight,
    "--a-heading-tracking": t.headingTracking,
    "--a-heading-transform": t.headingTransform,
    "--a-heading-leading": t.headingLeading,
    "--a-page": t.page,
    "--a-ink": t.ink,
    "--a-muted": t.muted,
    "--a-surface": t.surface,
    "--a-line": t.line,
    "--a-space": t.space,
    "--a-gap": t.gap,
    "--a-radius": t.radius,
    "--a-radius-lg": t.radiusLg,
    "--a-radius-button": t.radiusButton,
  } as CSSProperties;
}
