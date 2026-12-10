import type { NextConfig } from "next";

// Derrière le tunnel Cloudflare, Origin et Host sont identiques (qg.<domaine>) : aucune entrée n'est requise.
// L'hôte public est tout de même déclaré (DASHBOARD_URL) au cas où un proxy remplacerait l'en-tête Host.
function dashboardHost(): string[] {
  try {
    return process.env.DASHBOARD_URL ? [new URL(process.env.DASHBOARD_URL).host] : [];
  } catch {
    return [];
  }
}

const nextConfig: NextConfig = {
  // Dashboard d'administration : chaque page dépend de la session et doit
  // afficher des données fraîches. Pas de Cache Components ici (rendu
  // dynamique classique, invalidation via revalidatePath après chaque action).
  poweredByHeader: false,
  // Envoi de photos (base64, ~3 Mo après redimensionnement) via Server Action : défaut = 1 Mo.
  experimental: { serverActions: { bodySizeLimit: "12mb", allowedOrigins: dashboardHost() } },
  async headers() {
    return [
      {
        // Le service worker doit toujours être revalidé ; CSP stricte pour ce script.
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
