export type ImageSources = { src: string; srcSet?: string };

/**
 * Variantes responsives d'une photo du bucket public Supabase.
 * Le backend publie `<base>-400.webp` et `<base>-800.webp` à côté de l'original (1600 px max).
 * Toute autre URL (externe, autre bucket, déjà suffixée, avec query) reste telle quelle.
 */
export function imageSources(url: string, supabaseUrl: string, bucket = "site-media"): ImageSources {
  const prefix = `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/${bucket}/`;
  if (!url.startsWith(prefix) || !url.endsWith(".webp") || /[?#]/.test(url)) return { src: url };
  const base = url.slice(0, -".webp".length);
  if (/-(400|800)$/.test(base)) return { src: url };
  return { src: url, srcSet: `${base}-400.webp 400w, ${base}-800.webp 800w, ${url} 1600w` };
}
