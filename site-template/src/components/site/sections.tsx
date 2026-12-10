import { trackFor } from "@/lib/click-kind";
import { DirectionsMenu } from "@/components/site/directions-menu";
import { ProductName } from "@/components/site/product-name";
import { focalStyle, type FocalPoints } from "@/lib/focal";
import type { SiteConfig } from "@/lib/site-config";

import { Photo } from "./photo";
import { CtaIcon, StarIcon } from "./icons";

const numberFr = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });


function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="font-heading text-2xl font-bold tracking-tight sm:text-3xl">{children}</h2>;
}

export function Hero({ hero, name, focalPoints }: { hero: SiteConfig["hero"]; name: string; focalPoints?: FocalPoints | null }) {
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
      <div className="absolute inset-0 -z-10 bg-gradient-to-t from-black/80 via-black/50 to-black/30" />
      <div className="mx-auto flex min-h-[70svh] max-w-5xl flex-col justify-end gap-4 px-4 pt-24 pb-10 sm:min-h-[60vh] sm:justify-center">
        <h1 className="font-heading text-4xl leading-tight font-extrabold tracking-tight text-balance sm:text-5xl">
          {hero.headline}
        </h1>
        <p className="max-w-2xl text-lg text-pretty text-white/85 sm:text-xl">{hero.subheadline}</p>
        <a
          href={hero.ctaLink}
          data-track={trackFor(hero.ctaLink)}
          className="mt-2 hidden w-fit items-center gap-2 rounded-full bg-brand px-6 py-3 text-base font-semibold text-brand-contrast shadow-lg transition motion-reduce:transition-none hover:opacity-90 md:inline-flex"
        >
          <CtaIcon href={hero.ctaLink} className="size-5" />
          {hero.ctaText}
        </a>
      </div>
    </section>
  );
}

export function Services({ items, title, focalPoints }: { items: SiteConfig["servicesOrMenu"]; title: string; focalPoints?: FocalPoints | null }) {
  return (
    <section id="services" className="mx-auto max-w-5xl px-4 py-12 sm:py-16">
      <SectionTitle>{title}</SectionTitle>
      <ul className="mt-6 grid gap-x-10 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.name} className="flex gap-4 border-b border-black/10 py-4">
            {item.image && (
              <Photo
                src={item.image}
                alt=""
                sizes="80px"
                style={focalStyle({ focalPoints }, item.image)}
                className="size-16 shrink-0 rounded-xl object-cover ring-1 ring-black/5 sm:size-20"
              />
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-4">
                <h3 className="font-semibold"><ProductName name={item.name} priceShown={Boolean(item.price)} refClassName="text-neutral-600" /></h3>
                {item.price && <span className="shrink-0 font-semibold text-brand">{item.price}</span>}
              </div>
              {item.description && <p className="mt-1 text-sm text-neutral-600">{item.description}</p>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Vraies photos du commerce (ancien site, fiche Google), copiées dans le stockage Vitro. */
export function Gallery({ images, focalPoints }: { images: SiteConfig["gallery"]; focalPoints?: FocalPoints | null }) {
  if (images.length === 0) return null;
  return (
    <section id="photos" className="mx-auto max-w-5xl px-4 pb-12 sm:pb-16">
      <SectionTitle>En images</SectionTitle>
      <ul className="mt-6 grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3">
        {images.map((image, i) => (
          // Première photo en grand sur mobile quand le nombre est impair : pas de trou dans la grille.
          <li key={image.url} className={i === 0 && images.length % 2 === 1 ? "col-span-2 sm:col-span-1" : undefined}>
            <Photo
              src={image.url}
              alt={image.alt}
              sizes="(min-width: 1024px) 336px, (min-width: 640px) 33vw, 50vw"
              style={focalStyle({ focalPoints }, image.url)}
              className={`w-full rounded-xl object-cover ring-1 ring-black/5 ${
                i === 0 && images.length % 2 === 1 ? "aspect-[4/3] sm:aspect-square" : "aspect-square"
              }`}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

function Stars({ rating }: { rating: number }) {
  const percent = Math.max(0, Math.min(100, (rating / 5) * 100));
  return (
    <span className="relative inline-flex" role="img" aria-label={`${numberFr.format(rating)} sur 5`}>
      <span className="flex text-neutral-300">
        {Array.from({ length: 5 }, (_, i) => (
          <StarIcon key={i} className="size-5" />
        ))}
      </span>
      <span className="absolute inset-0 flex overflow-hidden text-amber-400" style={{ width: `${percent}%` }}>
        {Array.from({ length: 5 }, (_, i) => (
          <StarIcon key={i} className="size-5 shrink-0" />
        ))}
      </span>
    </span>
  );
}

export function Reviews({ socialProof }: { socialProof: SiteConfig["socialProof"] }) {
  if (socialProof.reviewCount === 0 && socialProof.featuredReviews.length === 0) return null;
  return (
    <section id="avis" className="bg-accent text-accent-contrast">
      <div className="mx-auto max-w-5xl px-4 py-12 sm:py-16">
        <SectionTitle>Ils nous recommandent</SectionTitle>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <Stars rating={socialProof.rating} />
          <span className="font-semibold">{numberFr.format(socialProof.rating)}/5</span>
          <span className="opacity-75">· {socialProof.reviewCount.toLocaleString("fr-FR")} avis Google</span>
        </div>
        {socialProof.featuredReviews.length > 0 && (
          <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {socialProof.featuredReviews.map((review) => (
              <li key={`${review.author}-${review.text.slice(0, 20)}`}>
                <figure className="h-full rounded-2xl bg-white p-5 text-neutral-900 shadow-sm ring-1 ring-black/5">
                  <blockquote className="text-pretty">« {review.text} »</blockquote>
                  <figcaption className="mt-3 text-sm font-semibold text-neutral-600">{review.author}</figcaption>
                </figure>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

export function PracticalInfo({ info }: { info: SiteConfig["practicalInfo"] }) {
  return (
    <section id="infos" className="mx-auto max-w-5xl px-4 py-12 sm:py-16">
      <SectionTitle>Infos pratiques</SectionTitle>
      <div className="mt-6 grid gap-8 sm:grid-cols-2">
        <div>
          <h3 className="font-semibold">Horaires</h3>
          <ul className="mt-2 space-y-1 text-neutral-700">
            {info.hours.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="font-semibold">Adresse</h3>
          <address className="mt-2 text-neutral-700 not-italic">{info.address}</address>
          <DirectionsMenu address={info.address} showVcard={info.address.trim().length > 0} variant="v1" />
        </div>
      </div>
      {/* Carte chargée seulement à la demande : pas de cookies Google ni de
          requêtes tierces tant que le visiteur ne l'ouvre pas (RGPD + vitesse). */}
      <details className="group mt-8 overflow-hidden rounded-2xl ring-1 ring-black/10">
        <summary className="cursor-pointer list-none bg-neutral-50 px-5 py-4 font-semibold select-none">
          <span className="group-open:hidden">Afficher la carte</span>
          <span className="hidden group-open:inline">Masquer la carte</span>
        </summary>
        <iframe
          src={info.googleMapsEmbedUrl}
          title={`Carte : ${info.address}`}
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          className="aspect-[4/3] w-full border-0 sm:aspect-[16/7]"
        />
      </details>
    </section>
  );
}
