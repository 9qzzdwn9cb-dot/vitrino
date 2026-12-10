import { trackFor } from "@/lib/click-kind";
import { focalStyle, type FocalPoints } from "@/lib/focal";
import type { Slot } from "@/lib/opening-hours";
import type { SiteConfig } from "@/lib/site-config";
import type { SectionDef } from "@/lib/site-config";

import { DirectionsMenu } from "@/components/site/directions-menu";
import { CtaIcon } from "../icons";
import { Photo } from "../photo";
import { numberFr } from "./common";
import { OpenStatus } from "./open-status";

type Variant = Extract<SectionDef, { type: "hero" }>["variant"];

function DesktopCta({ hero }: { hero: SiteConfig["hero"] }) {
  // Sur mobile, le bouton sticky du shell prend le relais.
  return (
    <a
      href={hero.ctaLink}
      data-track={trackFor(hero.ctaLink)}
      className="mt-2 hidden w-fit items-center gap-2 rounded-a-button bg-brand px-6 py-3 text-base font-semibold text-brand-contrast shadow-lg transition motion-reduce:transition-none hover:opacity-90 md:inline-flex"
    >
      <CtaIcon href={hero.ctaLink} className="size-5" />
      {hero.ctaText}
    </a>
  );
}

/** Note et nombre d'avis, quand aucune section témoignages ne les affiche. */
function ProofLine({ proof, className }: { proof?: SiteConfig["socialProof"]; className: string }) {
  if (!proof || proof.reviewCount === 0) return null;
  return (
    <p className={`font-semibold ${className}`}>
      <span aria-hidden>★ </span>
      {numberFr.format(proof.rating)}/5 · {proof.reviewCount.toLocaleString("fr-FR")} avis Google
    </p>
  );
}

/** Adresse et menu « Itinéraire », discrets, sous l'accroche. */
function AddressLine({ address, className }: { address?: string; className: string }) {
  const text = address?.trim();
  if (!text) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <address className={`text-sm not-italic ${className}`}>{text}</address>
      <DirectionsMenu address={text} showVcard={false} variant="v2" compact />
    </div>
  );
}

export function HeroSection({
  hero,
  name,
  variant,
  proof,
  week,
  address,
  focalPoints,
}: {
  hero: SiteConfig["hero"];
  name: string;
  variant: Variant;
  /** À fournir uniquement si la section témoignages est absente. */
  proof?: SiteConfig["socialProof"];
  /** Semaine d'ouverture : pastille sous l'accroche, mobile uniquement (null = masquée). */
  week?: Slot[][] | null;
  /** Adresse du commerce (practicalInfo.address), affichée avec l'itinéraire. */
  address?: string;
  focalPoints?: FocalPoints | null;
}) {
  const status = week ? <OpenStatus week={week} hidden={false} className="w-fit md:hidden" /> : null;
  if (variant === "full-bleed-overlay") {
    return (
      <section className="relative isolate overflow-hidden bg-neutral-900 text-white">
        <Photo
          src={hero.heroImage}
          alt={hero.heroImageAlt ?? name}
          sizes="100vw"
          priority
          style={focalStyle({ focalPoints }, hero.heroImage)}
          className="absolute inset-0 -z-10 size-full object-cover"
        />
        <div className="absolute inset-0 -z-10 bg-gradient-to-t from-black/85 via-black/55 to-black/30" />
        <div className="mx-auto flex min-h-[70svh] max-w-5xl flex-col justify-end gap-4 px-4 pt-24 pb-10 sm:min-h-[60vh] sm:justify-center">
          <h1 className="a-heading text-4xl text-balance sm:text-6xl">{hero.headline}</h1>
          <p className="max-w-2xl text-lg text-pretty text-white/90 sm:text-xl">{hero.subheadline}</p>
          {status}
          <AddressLine address={address} className="text-white/90" />
          <ProofLine proof={proof} className="text-white" />
          <DesktopCta hero={hero} />
        </div>
      </section>
    );
  }

  if (variant === "compact-typographic") {
    return (
      <section className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-5xl flex-col gap-4 px-4 py-12 sm:py-20">
          <span aria-hidden className="block h-1 w-16 bg-brand" />
          <h1 className="a-heading max-w-3xl text-4xl text-balance sm:text-6xl">{hero.headline}</h1>
          <p className="max-w-2xl text-lg text-pretty text-muted sm:text-xl">{hero.subheadline}</p>
          {status}
          <AddressLine address={address} className="text-muted" />
          <ProofLine proof={proof} className="text-ink" />
          <DesktopCta hero={hero} />
        </div>
      </section>
    );
  }

  // split-image : image au-dessus du texte sur mobile, côte à côte dès md.
  return (
    <section className="bg-page">
      <div className="mx-auto grid max-w-5xl items-center gap-6 px-4 py-6 md:grid-cols-2 md:gap-10 md:py-14">
        <Photo
          src={hero.heroImage}
          alt={hero.heroImageAlt ?? name}
          sizes="(min-width: 768px) 50vw, 100vw"
          priority
          style={focalStyle({ focalPoints }, hero.heroImage)}
          className="aspect-[4/3] w-full rounded-a-lg object-cover md:order-2 md:aspect-[4/5]"
        />
        <div className="flex flex-col gap-4 md:order-1">
          <h1 className="a-heading text-4xl text-balance sm:text-5xl">{hero.headline}</h1>
          <p className="text-lg text-pretty text-muted">{hero.subheadline}</p>
          {status}
          <AddressLine address={address} className="text-muted" />
          <ProofLine proof={proof} className="text-ink" />
          <DesktopCta hero={hero} />
        </div>
      </div>
    </section>
  );
}
