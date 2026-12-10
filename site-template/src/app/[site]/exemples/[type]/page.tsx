import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { ExampleBanner } from "@/components/root/example-banner";
import { SiteShell } from "@/components/site/site-shell";
import { SiteSections } from "@/components/site/v2/render";
import { EXAMPLE_TYPES, exampleSite } from "@/lib/examples";
import { ROOT_KEY } from "@/lib/host";
import { resolveSite } from "@/lib/resolve";

export async function generateStaticParams() {
  return EXAMPLE_TYPES.map((type) => ({ site: ROOT_KEY, type }));
}

export async function generateMetadata({ params }: PageProps<"/[site]/exemples/[type]">): Promise<Metadata> {
  const example = exampleSite((await params).type);
  if (!example) return {};
  return {
    title: `${example.name} (exemple fictif)`,
    description: "Exemple fictif de site pour un commerce de proximité. Ce commerce n'existe pas.",
    robots: { index: false, follow: false },
  };
}

/**
 * Exemple fictif rendu par le même moteur que les sites clients. Domaine racine uniquement.
 * Aucun comptage de visite ni de clic (trackVisits désactivé), jamais indexé.
 */
export default async function ExamplePage({ params }: PageProps<"/[site]/exemples/[type]">) {
  const { site: siteKey, type } = await params;
  const resolved = await resolveSite(siteKey, `/exemples/${type}`);
  if (resolved?.kind !== "root") notFound();
  const site = exampleSite(type);
  if (!site) notFound();

  return (
    <>
      <ExampleBanner />
      <SiteShell site={site} trackVisits={false}>
        <SiteSections site={site} />
      </SiteShell>
    </>
  );
}
