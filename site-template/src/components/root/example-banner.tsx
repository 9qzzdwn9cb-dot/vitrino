import Link from "next/link";

import { env } from "@/lib/env";

/** Bandeau fixe en haut d'une page d'exemple : le commerce n'existe pas. */
export function ExampleBanner() {
  const { BRAND_NAME } = env();
  return (
    <aside aria-label="Exemple fictif" className="on-dark sticky top-0 z-50 border-b-2 border-white bg-enseigne text-white">
      <p className="mx-auto flex max-w-5xl flex-wrap items-center justify-center gap-x-3 gap-y-0 px-4 py-2 text-center text-base font-semibold sm:text-lg">
        <span>Exemple fictif — ce commerce n&apos;existe pas.</span>
        <Link href="/" className="inline-flex min-h-11 items-center underline underline-offset-4">
          Retour à {BRAND_NAME}
        </Link>
      </p>
    </aside>
  );
}
