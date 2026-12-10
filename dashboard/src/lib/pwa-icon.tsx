import "server-only";

import { ImageResponse } from "next/og";

import { PWA_ACCENT, PWA_BACKGROUND, brandInitial } from "@/lib/pwa";

/** Icône carrée : fond plein (le masque iOS/Android l'arrondit), lettre dans les 80 % centraux. */
export function renderIcon(size: number): ImageResponse {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: PWA_BACKGROUND,
          color: PWA_ACCENT,
          fontSize: Math.round(size * 0.52),
          fontWeight: 700,
        }}
      >
        {brandInitial()}
      </div>
    ),
    { width: size, height: size },
  );
}
