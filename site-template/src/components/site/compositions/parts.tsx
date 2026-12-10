import { directionLinks } from "@/lib/directions";
import type { ServiceIcon } from "@/lib/compositions";
import type { PublicSite } from "@/lib/site";

import { FaqSection } from "../v2/faq";
import type { SectionDef } from "@/lib/site-config";

/** Lien Google Maps du commerce (même construction que le menu « Itinéraire » existant). */
export function mapsHref(address: string): string {
  return directionLinks(address)[1].href;
}

export function DirectionsLink({ address, className, children }: { address: string; className: string; children: React.ReactNode }) {
  return (
    <a href={mapsHref(address)} data-track="DIRECTIONS" target="_blank" rel="noopener noreferrer" className={className}>
      {children}
      <span className="sr-only"> (nouvel onglet)</span>
    </a>
  );
}

/** FAQ après les horaires, si le site en a. */
export function CompositionFaq({
  site,
  variant,
  wrapClassName,
}: {
  site: PublicSite;
  variant: Extract<SectionDef, { type: "faq" }>["variant"];
  wrapClassName: string;
}) {
  const items = site.config.faq;
  if (!items || items.length === 0) return null;
  return (
    <div className={wrapClassName}>
      <FaqSection items={items} variant={variant} structuredData={!site.hibernating} bare />
    </div>
  );
}

const PATHS: Record<ServiceIcon, React.ReactNode> = {
  scissors: (
    <>
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12" />
    </>
  ),
  brush: (
    <>
      <path d="M4 20c4-1 6-4 7-8l5-8 3 2-5 8c-2 3-5 5-10 6z" />
      <path d="M11 12l3 2" />
    </>
  ),
  chignon: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M8 8c0 6 1 9 4 12 3-3 4-6 4-12" />
    </>
  ),
  comb: (
    <>
      <path d="M4 6h16v4H4z" />
      <path d="M6 10v8M9 10v8M12 10v8M15 10v8M18 10v8" />
    </>
  ),
};

/** Picto au trait, décoratif. */
export function ServiceGlyph({ icon }: { icon: ServiceIcon }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {PATHS[icon]}
    </svg>
  );
}

export const NO_PRICE_NOTE = "Tarifs au salon ou par téléphone.";
