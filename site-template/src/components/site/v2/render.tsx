import { Gallery, Hero, PracticalInfo, Reviews, Services } from "@/components/site/sections";
import { env } from "@/lib/env";
import { resolveLayout } from "@/lib/layout";
import { openWeekFor } from "@/lib/open-week";
import type { PublicSite } from "@/lib/site";

import { SalonNuancier } from "@/components/site/compositions/salon-nuancier";
import { SalonQuartier } from "@/components/site/compositions/salon-quartier";
import { BoulangerieArdoise } from "@/components/site/compositions/boulangerie-ardoise";
import { BoulangerieMie } from "@/components/site/compositions/boulangerie-mie";
import { catalogTitle } from "@/lib/catalog-title";
import { CatalogSection } from "./catalog";
import { FaqSection } from "./faq";
import { GallerySection } from "./gallery";
import { HeroSection } from "./hero";
import { PracticalInfoSection } from "./practical-info";
import { QuoteRequestSection } from "./quote-request";
import { TestimonialsSection } from "./testimonials";

/**
 * Corps de la page d'accueil. Sans archétype : mise en page v1 historique,
 * strictement inchangée. Avec archétype : sections v2 dans l'ordre configuré
 * (le header est rendu par <SiteShell>).
 */
export function SiteSections({ site }: { site: PublicSite }) {
  const { hero, servicesOrMenu, gallery, socialProof, practicalInfo, focalPoints } = site.config;
  const layout = resolveLayout(site.config);
  const week = layout.kind === "v2" ? openWeekFor(site) : null;
  const hasTestimonials = layout.kind === "v2" && layout.sections.some((section) => section.type === "testimonials");

  if (layout.kind === "v1") {
    return (
      <>
        <Hero hero={hero} name={site.name} focalPoints={focalPoints} />
        <Services items={servicesOrMenu} title={catalogTitle(site.niche)} focalPoints={focalPoints} />
        <Gallery images={gallery} focalPoints={focalPoints} />
        <Reviews socialProof={socialProof} />
        <PracticalInfo info={practicalInfo} />
      </>
    );
  }

  // Composition de page (coiffeurs, boulangeries) : remplace les sections de l'accueil ; l'ordre des sections ne s'applique pas.
  const composition = site.config.composition;
  if (composition) {
    const faq = layout.sections.find((section) => section.type === "faq");
    const faqVariant = faq?.type === "faq" ? faq.variant : "accordion";
    // Devis (réglé par le fondateur) : gardé sous la composition, comme dans la pile de sections.
    const quoteState = site.quoteState;
    const hasQuote = layout.sections.some((section) => section.type === "quote_request");
    return (
      <>
        {composition === "salon-nuancier" && <SalonNuancier site={site} faqVariant={faqVariant} />}
        {composition === "salon-quartier" && <SalonQuartier site={site} faqVariant={faqVariant} />}
        {composition === "boulangerie-ardoise" && <BoulangerieArdoise site={site} faqVariant={faqVariant} />}
        {composition === "boulangerie-mie" && <BoulangerieMie site={site} faqVariant={faqVariant} />}
        {hasQuote && quoteState !== "hidden" ? (
          <QuoteRequestSection
            services={site.config.quoteRequest?.services ?? []}
            state={quoteState}
            businessName={site.name}
            brandName={env().BRAND_NAME}
          />
        ) : null}
      </>
    );
  }

  return (
    <>
      {layout.sections.map((section) => {
        switch (section.type) {
          case "header":
          case "flash_banner": // rendu par <SiteShell> (au-dessus de l'en-tête)
            return null;
          case "faq":
            return site.config.faq ? <FaqSection key="faq" items={site.config.faq} variant={section.variant} structuredData={!site.hibernating} /> : null;
          case "quote_request":
            return site.quoteState === "hidden" ? null : (
              <QuoteRequestSection
                key="quote_request"
                services={site.config.quoteRequest?.services ?? []}
                state={site.quoteState}
                businessName={site.name}
                brandName={env().BRAND_NAME}
              />
            );
          case "hero":
            return <HeroSection key="hero" hero={hero} name={site.name} variant={section.variant} proof={hasTestimonials ? undefined : socialProof} week={week} address={practicalInfo.address} focalPoints={focalPoints} />;
          case "catalog":
            return <CatalogSection key="catalog" items={servicesOrMenu} variant={section.variant} title={catalogTitle(site.niche)} focalPoints={focalPoints} />;
          case "gallery":
            return <GallerySection key="gallery" images={gallery} variant={section.variant} focalPoints={focalPoints} />;
          case "testimonials":
            return <TestimonialsSection key="testimonials" proof={socialProof} variant={section.variant} />;
          case "practical_info":
            return <PracticalInfoSection key="practical_info" info={practicalInfo} week={week} />;
        }
      })}
    </>
  );
}
