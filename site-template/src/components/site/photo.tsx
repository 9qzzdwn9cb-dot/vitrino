import type { ImgHTMLAttributes } from "react";

import { env } from "@/lib/env";
import { imageSources } from "@/lib/image-sources";

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "srcSet" | "sizes" | "loading" | "decoding" | "alt"> & {
  src: string;
  alt: string;
  sizes: string;
  /** Image principale (hero) : chargée en priorité, jamais en lazy. */
  priority?: boolean;
};

/**
 * Photo de commerce : <img> natif (pas d'optimisation d'images Next.js, CLAUDE.md §3) avec
 * variantes 400/800 px du bucket Supabase quand elles existent. Composant serveur.
 */
export function Photo({ src, alt, sizes, priority = false, ...rest }: Props) {
  const sources = imageSources(src, env().SUPABASE_URL);
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      {...rest}
      src={sources.src}
      srcSet={sources.srcSet}
      sizes={sources.srcSet ? sizes : undefined}
      alt={alt}
      decoding="async"
      loading={priority ? undefined : "lazy"}
      fetchPriority={priority ? "high" : undefined}
    />
  );
}
