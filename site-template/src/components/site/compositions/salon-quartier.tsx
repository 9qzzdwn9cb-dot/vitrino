import { trackFor } from "@/lib/click-kind";
import { hoursRows, pickFeaturedQuote, pickServiceIcon, ratingFr, shortestReview } from "@/lib/compositions";
import { focalStyle } from "@/lib/focal";
import { openWeekFor } from "@/lib/open-week";
import { parseHours } from "@/lib/opening-hours";
import type { SectionDef } from "@/lib/site-config";
import type { PublicSite } from "@/lib/site";

import { phoneOf } from "../v2/common";
import { Photo } from "../photo";
import { SalonHours, SalonStatus } from "./live";
import { CompositionFaq, DirectionsLink, NO_PRICE_NOTE, ServiceGlyph } from "./parts";

function Stars({ rating }: { rating: number }) {
  const full = Math.max(0, Math.min(5, Math.round(rating)));
  return (
    <span className="cmp-b-stars" role="img" aria-label={`${ratingFr(rating)} sur 5`}>
      {"★".repeat(full)}
      {"☆".repeat(5 - full)}
    </span>
  );
}

/** Composition B « Le salon d'à côté » : photo en grand, fiche pratique posée dessus, avis répétés. */
export function SalonQuartier({ site, faqVariant }: { site: PublicSite; faqVariant: Extract<SectionDef, { type: "faq" }>["variant"] }) {
  const { hero, servicesOrMenu, gallery, socialProof, practicalInfo, legal, focalPoints, highlights } = site.config;
  const phone = phoneOf(hero.ctaLink, legal.contact);
  const isPhoneCta = hero.ctaLink.startsWith("tel:") && phone !== null;
  const week = openWeekFor(site);
  const parsed = parseHours(practicalInfo.hours);
  const rows = parsed.ok ? hoursRows(parsed.week) : null;
  const hasPrice = servicesOrMenu.some((item) => item.price);
  const showReviews = socialProof.reviewCount > 0;
  const repeated = highlights && highlights.length >= 2 ? highlights : null;
  const vedette = repeated ? null : (pickFeaturedQuote(socialProof.featuredReviews) ?? shortestReview(socialProof.featuredReviews));

  return (
    <div className="cmp-b">
      <div className="cmp-b-hero">
        <Photo
          src={hero.heroImage}
          alt={hero.heroImageAlt ?? site.name}
          sizes="(min-width: 900px) 60vw, 100vw"
          priority
          style={focalStyle({ focalPoints }, hero.heroImage)}
          className="cmp-b-photo"
        />
        <div className="cmp-b-card">
          <h1 className="a-heading">{site.name}</h1>
          <p className="cmp-b-what">{hero.subheadline}</p>
          {week && <SalonStatus week={week} variant="b" />}
          <a id="salon-actions" href={hero.ctaLink} data-track={trackFor(hero.ctaLink)} className="cmp-b-call">
            {isPhoneCta ? (
              <>
                <span>Appeler pour un rendez-vous</span>
                <b>{phone.label}</b>
              </>
            ) : (
              <b>{hero.ctaText}</b>
            )}
          </a>
          <div className="cmp-b-row">
            <DirectionsLink address={practicalInfo.address} className="cmp-b-ghost">
              Itinéraire
            </DirectionsLink>
            <a href="#horaires" className="cmp-b-ghost">
              Horaires
            </a>
          </div>
        </div>
      </div>

      <div className="cmp-b-wrap">
        {showReviews && (
          <section aria-labelledby="cmp-avis">
            {repeated ? (
              <>
                <h2 id="cmp-avis" className="a-heading">
                  Ce que les clients répètent
                </h2>
                <p className="cmp-b-lead">Relevé dans les avis Google du salon.</p>
                <ul className="cmp-b-said">
                  {repeated.map((text) => (
                    <li key={text}>
                      <figure>
                        <blockquote>« {text} »</blockquote>
                        <figcaption>Cité dans plusieurs avis</figcaption>
                      </figure>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <>
                <h2 id="cmp-avis" className="a-heading">
                  Ce qu&apos;en disent les clients
                </h2>
                {vedette && (
                  <figure className="cmp-b-vedette">
                    <blockquote>{vedette.text}</blockquote>
                    <figcaption>{vedette.author}</figcaption>
                  </figure>
                )}
              </>
            )}
            <div className="cmp-b-score">
              <b>{ratingFr(socialProof.rating)}</b>
              <Stars rating={socialProof.rating} />
              <span className="cmp-b-lead">{socialProof.reviewCount.toLocaleString("fr-FR")} avis Google</span>
            </div>
          </section>
        )}

        <section className="cmp-b-grid">
          <div>
            <h2 className="a-heading">Ce qu&apos;on fait</h2>
            <ul className="cmp-b-svc">
              {servicesOrMenu.map((item, index) => (
                <li key={`${index}-${item.name}`}>
                  <ServiceGlyph icon={pickServiceIcon(item.name)} />
                  <div>
                    <h3>{item.name}</h3>
                    {item.description && <p>{item.description}</p>}
                  </div>
                  {item.price && <b className="cmp-b-price">{item.price}</b>}
                </li>
              ))}
            </ul>
            {!hasPrice && <p className="cmp-note">{NO_PRICE_NOTE}</p>}
          </div>
          <div id="horaires">
            <h2 className="a-heading">Horaires</h2>
            {rows ? (
              <SalonHours rows={rows} kind="week" />
            ) : (
              <ul className="cmp-b-rawhours">
                {practicalInfo.hours.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            <div className="cmp-b-addr">
              <b>Adresse du salon</b>
              <address>{practicalInfo.address}</address>
              <DirectionsLink address={practicalInfo.address} className="cmp-b-link">
                Ouvrir dans Maps
              </DirectionsLink>
            </div>
          </div>
        </section>
      </div>

      {gallery.length >= 3 && (
        <div className="cmp-b-wrap">
          <section aria-labelledby="cmp-photos">
            <h2 id="cmp-photos" className="a-heading">
              Le salon en photos
            </h2>
            <div className="cmp-b-strip" role="region" aria-label="Photos du salon, faire défiler horizontalement" tabIndex={0}>
              {gallery.map((photo) => (
                <Photo
                  key={photo.url}
                  src={photo.url}
                  alt={photo.alt}
                  sizes="(min-width: 900px) 24vw, 62vw"
                  style={focalStyle({ focalPoints }, photo.url)}
                />
              ))}
            </div>
          </section>
        </div>
      )}

      <CompositionFaq site={site} variant={faqVariant} wrapClassName="cmp-b-wrap" />
    </div>
  );
}
