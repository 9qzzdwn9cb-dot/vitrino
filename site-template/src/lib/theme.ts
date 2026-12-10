import type { CSSProperties } from "react";

import type { SiteConfig } from "@/lib/site-config";

/** Luminance relative WCAG d'une couleur #RRGGBB. */
export function luminance(hex: string): number {
  const channel = (offset: number) => {
    const c = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrastRatio(a: number, b: number): number {
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

const DARK = "#111111";
const LIGHT = "#ffffff";

/** Couleur de texte (presque noir ou blanc) la plus lisible sur un fond donné. */
export function readableTextOn(background: string): string {
  const bg = luminance(background);
  return contrastRatio(bg, luminance(DARK)) >= contrastRatio(bg, luminance(LIGHT)) ? DARK : LIGHT;
}

/** Variables CSS du thème d'un site (consommées par Tailwind, cf. globals.css). */
export function themeStyle(theme: SiteConfig["theme"]): CSSProperties {
  return {
    "--brand": theme.primaryColor,
    "--brand-contrast": readableTextOn(theme.primaryColor),
    "--accent": theme.secondaryColor,
    "--accent-contrast": readableTextOn(theme.secondaryColor),
    "--heading-font": `var(--font-${theme.fontStyle})`,
  } as CSSProperties;
}
