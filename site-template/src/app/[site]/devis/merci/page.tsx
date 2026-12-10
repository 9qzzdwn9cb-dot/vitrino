import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { SiteShell } from "@/components/site/site-shell";
import { ROOT_KEY } from "@/lib/host";
import { resolveLayout } from "@/lib/layout";
import { resolveSite } from "@/lib/resolve";

export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

export const metadata: Metadata = {
  title: "Demande envoyée",
  robots: { index: false, follow: false },
};

export default async function QuoteThanksPage({ params }: PageProps<"/[site]/devis/merci">) {
  const resolved = await resolveSite((await params).site, "/devis/merci");
  if (resolved?.kind !== "site") notFound();

  const { site } = resolved;
  const v2 = resolveLayout(site.config).kind === "v2";

  return (
    <SiteShell site={site} trackVisits={false}>
      <div className={v2 ? "mx-auto max-w-3xl space-y-4 px-4 py-12 text-muted" : "mx-auto max-w-3xl space-y-4 px-4 py-12 text-neutral-700"}>
        <h1 className={v2 ? "a-heading text-3xl text-ink" : "font-heading text-3xl font-bold text-neutral-900"}>Merci, votre demande est envoyée</h1>
        <p role="status">Votre demande a bien été enregistrée. Elle sera transmise à {site.name}, qui reviendra vers vous.</p>
        <p>
          <Link href="/" className="underline underline-offset-4">
            Retour au site
          </Link>
        </p>
      </div>
    </SiteShell>
  );
}
