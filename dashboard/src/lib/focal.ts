import { z } from "zod";

/** Cadrage des photos : miroir du contrat `focalPoints` du site_config (x, y entiers 0..100, 45 entrées max). */
export const MAX_FOCAL_POINTS = 45;
export const FOCAL_STEP = 5;
export const CENTER: FocalPoint = { x: 50, y: 50 };

export type FocalPoint = { x: number; y: number };
export type FocalMap = Record<string, FocalPoint>;
export type SitePhoto = { url: string; roles: string[] };

const coordinate = z.number().int().min(0).max(100);
const httpsUrl = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      return new URL(value).protocol === "https:";
    } catch {
      return false;
    }
  }, "URL https:// attendue");

export const focalMapSchema = z
  .record(httpsUrl, z.object({ x: coordinate, y: coordinate }))
  .refine((map) => Object.keys(map).length <= MAX_FOCAL_POINTS, `Au plus ${MAX_FOCAL_POINTS} cadrages.`);

const clamp = (value: number): number => Math.min(100, Math.max(0, Math.round(value)));

export function clampPoint(point: FocalPoint): FocalPoint {
  return { x: clamp(point.x), y: clamp(point.y) };
}

/** Position du clic dans la vignette, en pourcentages entiers bornés 0..100. */
export function pointFromClick(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): FocalPoint {
  if (!(rect.width > 0) || !(rect.height > 0)) return { ...CENTER };
  return clampPoint({
    x: ((clientX - rect.left) / rect.width) * 100,
    y: ((clientY - rect.top) / rect.height) * 100,
  });
}

/** Déplacement au clavier (flèches = ±5), borné. */
export function nudgePoint(point: FocalPoint, dx: number, dy: number): FocalPoint {
  return clampPoint({ x: point.x + dx * FOCAL_STEP, y: point.y + dy * FOCAL_STEP });
}

const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const isHttps = (v: unknown): v is string => typeof v === "string" && httpsUrl.safeParse(v).success;

/**
 * Images utilisées par le site (photo principale, galerie, catalogue), dédupliquées par URL,
 * avec leur(s) rôle(s). Lecture tolérante d'un site_config brut.
 */
export function buildSitePhotos(config: unknown): SitePhoto[] {
  const root = obj(config);
  const byUrl = new Map<string, string[]>();
  const add = (url: unknown, role: string) => {
    if (!isHttps(url)) return;
    const roles = byUrl.get(url) ?? [];
    if (!roles.includes(role)) roles.push(role);
    byUrl.set(url, roles);
  };
  add(obj(root.hero).heroImage, "Photo principale");
  if (Array.isArray(root.gallery)) for (const image of root.gallery) add(obj(image).url, "Galerie");
  if (Array.isArray(root.servicesOrMenu)) {
    for (const item of root.servicesOrMenu) {
      const { name, image } = obj(item);
      add(image, typeof name === "string" && name.trim() ? name.trim() : "Catalogue");
    }
  }
  return [...byUrl].map(([url, roles]) => ({ url, roles }));
}

/** Cadrages existants du site_config, limités aux images utilisées et bien formés. */
export function readFocalPoints(config: unknown, photos: SitePhoto[]): FocalMap {
  const raw = obj(obj(config).focalPoints);
  const used = new Set(photos.map((p) => p.url));
  const out: FocalMap = {};
  for (const [url, value] of Object.entries(raw)) {
    const point = z.object({ x: coordinate, y: coordinate }).safeParse(value);
    if (used.has(url) && point.success) out[url] = point.data;
  }
  return out;
}

export function objectPosition(point: FocalPoint | undefined): string {
  const p = point ?? CENTER;
  return `${p.x}% ${p.y}%`;
}
