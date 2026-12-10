import { trackFor } from "@/lib/click-kind";
import Link from "next/link";

import { openWeekFor } from "@/lib/open-week";
import { catalogNavLabel } from "@/lib/catalog-title";
import type { PublicSite } from "@/lib/site";
import type { SectionDef } from "@/lib/site-config";

import { CtaIcon, PhoneIcon } from "../icons";
import { phoneOf } from "./common";
import { OpenStatus } from "./open-status";

type Variant = Extract<SectionDef, { type: "header" }>["variant"];

function CtaButton({ site }: { site: PublicSite }) {
  const { hero } = site.config;
  return (
    <a
      href={hero.ctaLink}
      data-track={trackFor(hero.ctaLink)}
      className="hidden shrink-0 items-center gap-2 rounded-a-button bg-brand px-4 py-2 text-sm font-semibold text-brand-contrast transition motion-reduce:transition-none hover:opacity-90 md:inline-flex"
    >
      <CtaIcon href={hero.ctaLink} className="size-4" />
      {hero.ctaText}
    </a>
  );
}

/** Liens d'ancre vers les seules sections réellement affichées. */
function navItems(sections: SectionDef[], showQuote: boolean, catalogLabel: string) {
  const has = (type: SectionDef["type"]) => sections.some((section) => section.type === type);
  return [
    { href: "/#services", label: catalogLabel, show: has("catalog") },
    { href: "/#photos", label: "Photos", show: has("gallery") },
    { href: "/#avis", label: "Avis", show: has("testimonials") },
    { href: "/#faq", label: "FAQ", show: has("faq") },
    { href: "/#devis", label: "Devis", show: showQuote && has("quote_request") },
    { href: "/#infos", label: "Infos", show: has("practical_info") },
  ].filter((item) => item.show);
}

export function SiteHeader({ site, variant, sections }: { site: PublicSite; variant: Variant; sections: SectionDef[] }) {
  const { hero, legal } = site.config;
  const phone = phoneOf(hero.ctaLink, legal.contact);

  if (variant === "centered-editorial") {
    return (
      <header className="border-b border-line bg-page">
        <div className="mx-auto flex max-w-5xl flex-col items-center gap-2 px-4 py-5">
          <Link href="/" className="a-heading text-center text-3xl sm:text-4xl">
            {site.name}
          </Link>
          <nav aria-label="Navigation du site" className="flex flex-wrap justify-center gap-x-6 gap-y-1 text-sm">
            {navItems(sections, site.quoteState !== "hidden", catalogNavLabel(site.niche)).map((item) => (
              <Link key={item.href} href={item.href} className="py-1 text-muted underline-offset-4 hover:text-ink hover:underline">
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
    );
  }

  const week = openWeekFor(site);
  const bar = variant === "top-bar-status" && (
    <div className="bg-surface text-sm">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-1.5">
        {phone ? (
          <a href={phone.href} className="inline-flex shrink-0 items-center gap-2 font-semibold whitespace-nowrap">
            <PhoneIcon className="size-4" />
            {phone.label}
          </a>
        ) : (
          <span className="truncate text-muted">{site.config.practicalInfo.address}</span>
        )}
        <div className="flex shrink-0 items-center gap-3">
          {/* Sous md, la pastille est affichée dans le héros : le bandeau garde ainsi le numéro sur une ligne à 375 px. */}
          {week && (
            <div className="hidden md:block">
              <OpenStatus week={week} hidden={false} />
            </div>
          )}
          <Link href="/#infos" className="py-1 whitespace-nowrap underline underline-offset-4">
            Horaires
          </Link>
        </div>
      </div>
    </div>
  );

  return (
    <header className="sticky top-0 z-20 border-b border-line bg-page/95 backdrop-blur">
      {bar}
      <div className="mx-auto flex h-14 max-w-5xl items-center justify-between gap-4 px-4">
        <Link href="/" className="a-heading truncate text-xl">
          {site.name}
        </Link>
        <CtaButton site={site} />
      </div>
    </header>
  );
}
