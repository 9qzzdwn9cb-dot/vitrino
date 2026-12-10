import type { Metadata } from "next";

import { env } from "@/lib/env";
import { ROOT_KEY } from "@/lib/host";

export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

export const metadata: Metadata = {
  title: "Opposition enregistrée",
  robots: { index: false, follow: false },
};

/**
 * Confirmation d'opposition. Volontairement indépendante de `resolveSite` : la démo est retirée par
 * l'opposition elle-même, donc ce site n'existe plus pour `get_public_site`. Aucune donnée du commerce.
 */
export default function OptOutThanksPage() {
  const { BRAND_NAME } = env();
  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-16 text-neutral-700">
      <h1 className="text-2xl font-bold text-neutral-900">Opposition enregistrée</h1>
      <p role="status">C&apos;est noté : vous ne serez plus contacté par {BRAND_NAME}.</p>
    </main>
  );
}
