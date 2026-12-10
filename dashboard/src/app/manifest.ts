import type { MetadataRoute } from "next";

import { env } from "@/lib/env";
import { PWA_BACKGROUND } from "@/lib/pwa";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `QG ${env().BRAND_NAME}`,
    short_name: "QG",
    start_url: "/",
    display: "standalone",
    background_color: PWA_BACKGROUND,
    theme_color: PWA_BACKGROUND,
    lang: "fr",
    icons: [
      { src: "/icon/192", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icon/512", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icon/512", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
