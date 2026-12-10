import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { RootLanding } from "@/components/root-landing";
import { SiteShell } from "@/components/site/site-shell";
import { SiteSections } from "@/components/site/v2/render";
import { env } from "@/lib/env";
import { ROOT_KEY } from "@/lib/host";
import { phoneOf } from "@/components/site/v2/common";
import { localBusinessJsonLd } from "@/lib/json-ld";
import { publicSiteUrl } from "@/lib/public-url";
import { resolveSite, siteRobots } from "@/lib/resolve";

// Cache Components exige au moins un paramètre connu au build : la page racine.
// Les sites clients sont rendus à la première visite puis servis depuis le cache.
export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

export async function generateMetadata({ params }: PageProps<"/[site]">): Promise<Metadata> {
  const siteKey = (await params).site;
  const resolved = await resolveSite(siteKey);
  if (!resolved) return {};
  if (resolved.kind === "root") {
    const { BRAND_NAME, MARKETING_DOMAIN } = env();
    const title = `${BRAND_NAME} : un site clair pour votre commerce`;
    const description =
      "Un site moderne, pensé pour le mobile, hébergé et entretenu pour vous. Vous le voyez avant de payer : essai gratuit 7 jours, sans engagement.";
    const url = `https://${MARKETING_DOMAIN}`;
    return {
      title: { absolute: title },
      description,
      alternates: { canonical: url },
      openGraph: { title, description, url, siteName: BRAND_NAME, type: "website", locale: "fr_FR" },
    };
  }

  const { site } = resolved;
  const url = publicSiteUrl(site, siteKey);
  const { hero } = site.config;
  return {
    title: `${site.name} — ${site.config.hero.headline}`,
    description: site.config.hero.subheadline,
    robots: siteRobots(site, siteKey),
    alternates: { canonical: url },
    openGraph: {
      title: site.name,
      description: hero.subheadline,
      url,
      siteName: site.name,
      images: [{ url: hero.heroImage, alt: hero.heroImageAlt ?? hero.headline }],
      type: "website",
      locale: "fr_FR",
    },
    twitter: { card: "summary_large_image" },
  };
}

export default async function SitePage({ params }: PageProps<"/[site]">) {
  const siteKey = (await params).site;
  const resolved = await resolveSite(siteKey);
  if (!resolved) notFound();
  if (resolved.kind === "root") return <RootLanding />;

  const { site } = resolved;
  const phone = phoneOf(site.config.hero.ctaLink, site.config.legal.contact);
  const jsonLd = localBusinessJsonLd({
    name: site.name,
    url: publicSiteUrl(site, siteKey),
    image: site.config.hero.heroImage,
    niche: site.niche,
    telephone: phone ? phone.href.slice("tel:".length) : null,
    address: site.config.practicalInfo.address,
    hours: site.config.practicalInfo.hours,
  });

  return (
    <SiteShell site={site}>
      <SiteSections site={site} />
      {/* En veille : pas de données structurées (page noindex, contenu non proposé aux robots). */}
      {!site.hibernating && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />}
    </SiteShell>
  );
}
