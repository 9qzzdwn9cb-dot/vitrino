import type { CSSProperties } from "react";
import { z } from "zod";

/** Point focal d'une photo, en pourcentage (0 = bord gauche/haut, 100 = bord droit/bas). */
export const MAX_FOCAL_POINTS = 45;

const coordinate = z.number().int().min(0).max(100);
const focalPointSchema = z.object({ x: coordinate, y: coordinate });

export type FocalPoint = z.infer<typeof focalPointSchema>;
export type FocalPoints = Record<string, FocalPoint>;

/**
 * Tolérant : une entrée invalide est ignorée (jamais de site perdu pour un cadrage),
 * l'ensemble est limité à 45 entrées. Rien d'exploitable = null (centré).
 */
export function sanitizeFocalPoints(raw: unknown): FocalPoints | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const out: FocalPoints = {};
  for (const [url, value] of Object.entries(raw)) {
    if (Object.keys(out).length >= MAX_FOCAL_POINTS) break;
    if (!url.startsWith("https://") || url.length > 2048) continue;
    const parsed = focalPointSchema.safeParse(value);
    if (parsed.success) out[url] = parsed.data;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** `object-position` d'une image recadrée ; undefined = centrée (pas d'attribut style). */
export function focalStyle(
  source: { focalPoints?: FocalPoints | null },
  url: string | null | undefined,
): CSSProperties | undefined {
  if (!url) return undefined;
  const point = source.focalPoints?.[url];
  if (!point) return undefined;
  return { objectPosition: `${point.x}% ${point.y}%` };
}
