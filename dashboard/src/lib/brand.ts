import "server-only";

import { env } from "@/lib/env";

/** Titre d'onglet : « {label} — QG {MARQUE} » ou « QG {MARQUE} ». */
export function pageTitle(label?: string): string {
  const base = `QG ${env().BRAND_NAME}`;
  return label ? `${label} — ${base}` : base;
}
