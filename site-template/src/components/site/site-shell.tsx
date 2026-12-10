import { trackFor } from "@/lib/click-kind";
import Link from "next/link";
import type { ReactNode } from "react";

import { showBrandBadge } from "@/lib/badge";
import { archetypeStyle } from "@/lib/archetypes";
import { compositionStyle } from "@/lib/composition-style";
import { env } from "@/lib/env";
import { resolveLayout } from "@/lib/layout";
import { prospectFooter } from "@/lib/prospect-footer";
import type { PublicSite } from "@/lib/site";
import { themeStyle } from "@/lib/theme";

import { CtaIcon } from "./icons";
import { ProspectNotice } from "./prospect-notice";
import { FlashBanner } from "./v2/flash-banner";
import { SiteHeader } from "./v2/header";
import { HibernationFrame } from "./hibernation-frame";
import { HibernationNotice } from "./hibernation-notice";
import { ClickPing } from "./click-ping";
import { StickyBar } from "./sticky-bar";
import { VisitPing } from "./visit-ping";

/** Habillage commun à toutes les pages d'un site client (accueil, mentions légales). */
export function SiteShell({
  site,
  children,
  trackVisits = true,
  legalPage = false,
}: {
  site: PublicSite;
  children: ReactNode;
  trackVisits?: boolean;
  /** Mentions légales : restent lisibles en veille (obligation LCEN), sans comptage. */
  legalPage?: boolean;
}) {
  if (site.hibernating && legalPage) return <ShellBody site={site} trackVisits={false}>{children}</ShellBody>;
  if (!site.hibernating) return <ShellBody site={site} trackVisits={trackVisits}>{children}</ShellBody>;
  // Essai en veille : site flouté et inerte derrière l'encart, jamais de comptage (ni visite ni clic).
  return (
    <HibernationFrame overlay={<HibernationNotice site={site} showBadge={showBrandBadge(site.status, site.plan)} />}>
      <ShellBody site={site} trackVisits={false}>
        {children}
      </ShellBody>
    </HibernationFrame>
  );
}

function ShellBody({
  site,
  children,
  trackVisits,
}: {
  site: PublicSite;
  children: ReactNode;
  trackVisits: boolean;
}) {
  const { hero, legal } = site.config;
  const { BRAND_NAME, MARKETING_DOMAIN } = env();
  const showVitroBadge = showBrandBadge(site.status, site.plan);
  const layout = resolveLayout(site.config);
  const mentions = prospectFooter(site.status);

  if (layout.kind === "v2") {
    const headerSection = layout.sections.find((section) => section.type === "header");
    const { flashBanner } = site.config;
    // `bannerActive` (jour de Paris) vient du cache de lecture, qui expire pile au changement d'état.
    const composition = site.config.composition ?? null;
    const showBanner = site.bannerActive && !!flashBanner && layout.sections.some((section) => section.type === "flash_banner");
    return (
      <div
        style={composition ? compositionStyle(composition, layout.archetype, layout.accent) : archetypeStyle(layout.archetype, layout.accent)}
        className="arch flex min-h-dvh flex-col pb-24 md:pb-0"
      >
        <a
          href="#contenu"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:font-semibold focus:text-neutral-900 focus:shadow-lg focus:outline-2 focus:outline-offset-2 focus:outline-neutral-900"
        >
          Aller au contenu
        </a>
        {mentions.notice && <ProspectNotice companyName={site.name} brandName={BRAND_NAME} v2 />}
        {showBanner && flashBanner && <FlashBanner banner={flashBanner} />}
        {/* Composition de page : sa propre barre (nom + téléphone) ou aucune, pas d'en-tête de sections. */}
        {!composition && (
          <SiteHeader
            site={site}
            variant={headerSection?.type === "header" ? headerSection.variant : "minimal-sticky"}
            sections={layout.sections}
          />
        )}
        {trackVisits && (
          <>
            <VisitPing />
            <ClickPing />
          </>
        )}
        <main id="contenu" tabIndex={-1} className="flex-1 focus:outline-none">{children}</main>

        <footer className="border-t border-line bg-surface text-sm text-muted">
          <div className="mx-auto flex max-w-5xl flex-col gap-3 px-4 py-8 sm:flex-row sm:items-center sm:justify-between">
            <p>© {legal.companyName}</p>
            <nav className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Link href="/mentions-legales" className="inline-flex min-h-6 items-center underline underline-offset-4">
                Mentions légales
              </Link>
              {mentions.privacy && (
                <Link href="/confidentialite" className="inline-flex min-h-6 items-center underline underline-offset-4">
                  Confidentialité
                </Link>
              )}
              {mentions.optOut && (
                <Link href="/ne-plus-etre-contacte" className="inline-flex min-h-6 items-center underline underline-offset-4">
                  Ne plus être contacté
                </Link>
              )}
              {showVitroBadge && (
                <a
                  href={`https://${MARKETING_DOMAIN}`}
                  className="inline-flex min-h-6 items-center rounded-full border border-line px-3 py-1 text-xs hover:text-ink"
                >
                  Propulsé par {BRAND_NAME}
                </a>
              )}
            </nav>
          </div>
          {mentions.notice && (
            <p className="mx-auto max-w-5xl px-4 pb-8 text-xs">
              Page de démonstration préparée par {BRAND_NAME} à partir de la fiche Google publique de ce commerce et des données
              publiques des entreprises (SIRENE).
            </p>
          )}
        </footer>

        {/* Bouton d'action principal, toujours à portée de pouce sur mobile
            (composition : n'apparaît qu'une fois les boutons du haut sortis de l'écran). */}
        {(() => {
          const bar = "fixed inset-x-0 bottom-0 z-30 border-t border-line bg-page/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden";
          const button = (
            <a
              href={hero.ctaLink}
              data-track={trackFor(hero.ctaLink)}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-a-button bg-brand text-base font-semibold text-brand-contrast shadow-lg active:scale-[0.99]"
            >
              <CtaIcon href={hero.ctaLink} className="size-5" />
              {hero.ctaText}
            </a>
          );
          return composition ? (
            <StickyBar watchId="salon-actions" className={bar}>
              {button}
            </StickyBar>
          ) : (
            <div className={bar}>{button}</div>
          );
        })()}
      </div>
    );
  }

  return (
    <div style={themeStyle(site.config.theme)} className="flex min-h-dvh flex-col pb-24 md:pb-0">
      <a
        href="#contenu"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:font-semibold focus:text-neutral-900 focus:shadow-lg focus:outline-2 focus:outline-offset-2 focus:outline-neutral-900"
      >
        Aller au contenu
      </a>
      {mentions.notice && <ProspectNotice companyName={site.name} brandName={BRAND_NAME} v2={false} />}
      <header className="sticky top-0 z-20 border-b border-black/5 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-4">
          <Link href="/" className="truncate font-heading text-lg font-bold">
            {site.name}
          </Link>
          <a
            href={hero.ctaLink}
            data-track={trackFor(hero.ctaLink)}
            className="hidden shrink-0 items-center gap-2 rounded-full bg-brand px-4 py-2 text-sm font-semibold text-brand-contrast transition motion-reduce:transition-none hover:opacity-90 md:inline-flex"
          >
            <CtaIcon href={hero.ctaLink} className="size-4" />
            {hero.ctaText}
          </a>
        </div>
      </header>

      {trackVisits && (
          <>
            <VisitPing />
            <ClickPing />
          </>
        )}
      <main id="contenu" tabIndex={-1} className="flex-1 focus:outline-none">{children}</main>

      <footer className="border-t border-black/5 bg-neutral-50 text-sm text-neutral-600">
        <div className="mx-auto flex max-w-5xl flex-col gap-3 px-4 py-8 sm:flex-row sm:items-center sm:justify-between">
          <p>© {legal.companyName}</p>
          <nav className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Link href="/mentions-legales" className="inline-flex min-h-6 items-center underline-offset-4 hover:underline">
              Mentions légales
            </Link>
            {mentions.privacy && (
              <Link href="/confidentialite" className="inline-flex min-h-6 items-center underline-offset-4 hover:underline">
                Confidentialité
              </Link>
            )}
            {mentions.optOut && (
              <Link href="/ne-plus-etre-contacte" className="inline-flex min-h-6 items-center underline-offset-4 hover:underline">
                Ne plus être contacté
              </Link>
            )}
            {showVitroBadge && (
              <a
                href={`https://${MARKETING_DOMAIN}`}
                className="inline-flex min-h-6 items-center rounded-full border border-black/10 px-3 py-1 text-xs text-neutral-500 hover:text-neutral-800"
              >
                Propulsé par {BRAND_NAME}
              </a>
            )}
          </nav>
        </div>
        {mentions.notice && (
          <p className="mx-auto max-w-5xl px-4 pb-8 text-xs">
            Page de démonstration préparée par {BRAND_NAME} à partir de la fiche Google publique de ce commerce et des données
            publiques des entreprises (SIRENE).
          </p>
        )}
      </footer>

      {/* Bouton d'action principal, toujours à portée de pouce sur mobile. */}
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-black/5 bg-white/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:hidden">
        <a
          href={hero.ctaLink}
          data-track={trackFor(hero.ctaLink)}
          className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-brand text-base font-semibold text-brand-contrast shadow-lg active:scale-[0.99]"
        >
          <CtaIcon href={hero.ctaLink} className="size-5" />
          {hero.ctaText}
        </a>
      </div>
    </div>
  );
}
