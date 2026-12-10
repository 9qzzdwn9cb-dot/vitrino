import type { Metadata } from "next";

import { env } from "@/lib/env";
import { ROOT_KEY } from "@/lib/host";

export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

export const metadata: Metadata = {
  title: "Opposition non enregistrée",
  robots: { index: false, follow: false },
};

/** Échec technique : indépendante de `resolveSite`, sans donnée du commerce. */
export default function OptOutErrorPage() {
  const { BRAND_CONTACT } = env();
  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-16 text-neutral-700">
      <h1 className="text-2xl font-bold text-neutral-900">Votre demande n&apos;a pas pu être enregistrée</h1>
      <p role="status">
        Un problème technique est survenu. Répondez STOP au SMS reçu
        {BRAND_CONTACT && (
          <>
            {" "}ou écrivez à{" "}
            <a href={BRAND_CONTACT.startsWith("+") ? `tel:${BRAND_CONTACT}` : `mailto:${BRAND_CONTACT}`} className="underline underline-offset-4">
              {BRAND_CONTACT}
            </a>
          </>
        )}
        {" "}: votre opposition sera prise en compte.
      </p>
    </main>
  );
}
