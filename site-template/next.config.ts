import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Cache Components : les données Supabase sont mises en cache ('use cache')
  // et invalidées à la demande via /api/revalidate (tags par site).
  cacheComponents: true,
  // Désactivé volontairement : la première visite d'un site attend le rendu
  // complet (équivalent "fallback: blocking"), puis la page est servie depuis
  // le cache. Pas d'écran de chargement, vrai statut 404. Nos sites n'ont que
  // 2 pages, le préchargement partiel des <Link> n'apporte rien.
  // À revoir à la prochaine version majeure de Next.js (option supprimée).
  partialPrefetching: false,
  poweredByHeader: false,
  // Dev local multi-tenant : http://boulangerie-martin.localhost:3000
  allowedDevOrigins: ["*.localhost"],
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
