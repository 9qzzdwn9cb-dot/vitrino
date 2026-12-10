import { trackFor } from "@/lib/click-kind";
import { NUANCIER, hoursRows, nameScale, nuancierIndex, pickFeaturedQuote, ratingFr, splitName } from "@/lib/compositions";
import { focalStyle } from "@/lib/focal";
import { openWeekFor } from "@/lib/open-week";
import { parseHours } from "@/lib/opening-hours";
import type { SectionDef } from "@/lib/site-config";
import type { PublicSite } from "@/lib/site";

import { phoneOf } from "../v2/common";
import { Photo } from "../photo";
import { SalonHours, SalonStatus } from "./live";
import { CompositionFaq, DirectionsLink, NO_PRICE_NOTE } from "./parts";


/** Composition A « Nuancier » : photo d'abord, nom en très grand, carte de salon, gamme de tons. */
export function SalonNuancier({ site, faqVariant }: { site: PublicSite; faqVariant: Extract<SectionDef, { type: "faq" }>["variant"] }) {
  const { hero, servicesOrMenu, gallery, socialProof, practicalInfo, legal, focalPoints } = site.config;
  const phone = phoneOf(hero.ctaLink, legal.contact);
  const split = splitName(site.name);
  const scale = nameScale(split);
  const week = openWeekFor(site);
  const parsed = parseHours(practicalInfo.hours);
  const rows = parsed.ok ? hoursRows(parsed.week) : null;
  const colorAt = nuancierIndex(servicesOrMenu);
  const hasPrice = servicesOrMenu.some((item) => item.price);
  const photos = gallery.length >= 3 ? gallery.slice(0, gallery.length >= 5 ? 5 : 3) : [];

  const reviews = socialProof.reviewCount > 0 ? socialProof.featuredReviews : [];
  const featured = pickFeaturedQuote(reviews);
  const others = reviews.filter((review) => review !== featured).slice(0, 3);
  const showReviews = socialProof.reviewCount > 0;

  return (
    <div className="cmp-a">
      <div className="cmp-a-top">
        <span className="cmp-a-brand">{site.name}</span>
        {phone && (
          <a href={phone.href} data-track="CALL">
            {phone.label}
          </a>
        )}
      </div>

      <div className="cmp-a-hero">
        <Photo
          src={hero.heroImage}
          alt={hero.heroImageAlt ?? site.name}
          sizes="(min-width: 900px) 50vw, 100vw"
          priority
          style={focalStyle({ focalPoints }, hero.heroImage)}
          className="cmp-a-photo"
        />
        <div className="cmp-a-hero-text">
          <h1 className="cmp-a-name" style={{ "--cmp-scale": scale } as React.CSSProperties}>
            {split.top}
            {split.accent && (
              <>
                <br />
                <em>{split.accent}</em>
              </>
            )}
          </h1>
          <p className="cmp-a-what">{hero.subheadline}</p>
          <div id="salon-actions" className="cmp-a-actions">
            <a href={hero.ctaLink} data-track={trackFor(hero.ctaLink)} className="cmp-btn cmp-btn-main">
              {hero.ctaText}
            </a>
            <DirectionsLink address={practicalInfo.address} className="cmp-btn cmp-a-alt">
              Itinéraire
            </DirectionsLink>
          </div>
          {week && <SalonStatus week={week} variant="a" />}
        </div>
      </div>

      <div className="cmp-a-swatches" aria-hidden="true">
        {NUANCIER.map((color) => (
          <i key={color} style={{ background: color }} />
        ))}
      </div>

      <div className="cmp-a-wrap">
        <section className={`cmp-a-two${photos.length > 0 ? " cmp-a-two-photos" : ""}`}>
          <div className="cmp-a-menu">
            <h2 className="a-heading">Au salon</h2>
            <ul>
              {servicesOrMenu.map((item, index) => (
                <li key={`${index}-${item.name}`}>
                  <h3>{item.name}</h3>
                  {(item.price || index === colorAt) && (
                    <span className="cmp-a-end">
                      {index === colorAt && (
                        <span className="cmp-a-chips" aria-hidden="true">
                          {NUANCIER.map((color) => (
                            <i key={color} style={{ background: color }} />
                          ))}
                        </span>
                      )}
                      {item.price && <b className="cmp-a-price">{item.price}</b>}
                    </span>
                  )}
                  {item.description && <p>{item.description}</p>}
                </li>
              ))}
            </ul>
            {!hasPrice && <p className="cmp-note">{NO_PRICE_NOTE}</p>}
          </div>
          {photos.length > 0 && (
            <div className={`cmp-a-mosaic${photos.length >= 5 ? " cmp-a-mosaic-5" : ""}`}>
              {photos.map((photo, index) => (
                <Photo
                  key={photo.url}
                  src={photo.url}
                  alt={photo.alt}
                  sizes="(min-width: 900px) 30vw, 50vw"
                  style={focalStyle({ focalPoints }, photo.url)}
                  className={index === 0 ? "cmp-a-tall" : undefined}
                />
              ))}
            </div>
          )}
        </section>

        {showReviews && (
          <section aria-labelledby="cmp-avis">
            <h2 id="cmp-avis" className="sr-only">
              Avis des clients
            </h2>
            {featured && (
              <figure>
                <blockquote className="cmp-a-quote a-heading">{featured.text}</blockquote>
                <figcaption className="cmp-a-author">{featured.author}</figcaption>
              </figure>
            )}
            <p className="cmp-a-proof">
              <strong>{ratingFr(socialProof.rating)} / 5</strong> sur {socialProof.reviewCount.toLocaleString("fr-FR")} avis Google
            </p>
            {others.length > 0 && (
              <div className="cmp-a-more">
                {others.map((review, index) => (
                  <figure key={`${index}-${review.author}`}>
                    <blockquote>{review.text}</blockquote>
                    <figcaption>{review.author}</figcaption>
                  </figure>
                ))}
              </div>
            )}
          </section>
        )}

        <section id="horaires" className="cmp-a-info">
          <div>
            <h2 className="a-heading">Horaires</h2>
            {rows ? (
              <SalonHours rows={rows} kind="table" />
            ) : (
              <ul className="cmp-a-rawhours">
                {practicalInfo.hours.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h2 className="a-heading">Venir au salon</h2>
            <address className="cmp-a-address">{practicalInfo.address}</address>
            <DirectionsLink address={practicalInfo.address} className="cmp-a-link">
              Ouvrir dans Maps
            </DirectionsLink>
            {/* Carte à la demande : aucune requête Google tant que le visiteur ne l'ouvre pas. */}
            <details className="cmp-a-map">
              <summary>
                <span className="cmp-open-hide">Afficher la carte</span>
                <span className="cmp-open-show">Masquer la carte</span>
              </summary>
              <iframe
                src={practicalInfo.googleMapsEmbedUrl}
                title={`Carte : ${practicalInfo.address}`}
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
              />
            </details>
          </div>
        </section>
      </div>
      <CompositionFaq site={site} variant={faqVariant} wrapClassName="cmp-a-wrap" />
    </div>
  );
}
