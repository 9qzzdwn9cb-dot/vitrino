import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { SiteShell } from "@/components/site/site-shell";
import { ROOT_KEY } from "@/lib/host";
import { resolveLayout } from "@/lib/layout";
import { QUOTE_LIMITS } from "@/lib/quote-form";
import { resolveSite } from "@/lib/resolve";

export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

export const metadata: Metadata = {
  title: "Demande non envoyée",
  robots: { index: false, follow: false },
};

export default async function QuoteErrorPage({ params }: PageProps<"/[site]/devis/erreur">) {
  const resolved = await resolveSite((await params).site, "/devis/erreur");
  if (resolved?.kind !== "site") notFound();

  const { site } = resolved;
  const v2 = resolveLayout(site.config).kind === "v2";

  return (
    <SiteShell site={site} trackVisits={false}>
      <div className={v2 ? "mx-auto max-w-3xl space-y-4 px-4 py-12 text-muted" : "mx-auto max-w-3xl space-y-4 px-4 py-12 text-neutral-700"}>
        <h1 className={v2 ? "a-heading text-3xl text-ink" : "font-heading text-3xl font-bold text-neutral-900"}>Votre demande n&apos;a pas pu être envoyée</h1>
        <p role="status">Vérifiez les informations saisies, puis réessayez :</p>
        <ul className="list-disc space-y-1 pl-6">
          <li>le nom est obligatoire ({QUOTE_LIMITS.name} caractères au plus) ;</li>
          <li>indiquez au moins un téléphone (6 à 20 caractères : chiffres, espaces, points, tirets, parenthèses) ou un e-mail valide ;</li>
          <li>le message doit faire entre {QUOTE_LIMITS.messageMin} et {QUOTE_LIMITS.messageMax} caractères.</li>
        </ul>
        <p>Si le problème persiste, contactez directement le commerce par téléphone.</p>
        <p>
          <Link href="/#devis" className="underline underline-offset-4">
            Retour au formulaire
          </Link>
        </p>
      </div>
    </SiteShell>
  );
}
