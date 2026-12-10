import { trackFor } from "@/lib/click-kind";
import { hoursRows, hoursSentence, nameScale, pickFeaturedQuote, ratingFr, splitName } from "@/lib/compositions";
import { focalStyle } from "@/lib/focal";
import { openWeekFor } from "@/lib/open-week";
import { parseHours } from "@/lib/opening-hours";
import type { SectionDef } from "@/lib/site-config";
import type { PublicSite } from "@/lib/site";

import { Photo } from "../photo";
import { SalonHours, SalonStatus } from "./live";
import { CompositionFaq, DirectionsLink } from "./parts";

const BAKERY_NO_PRICE_NOTE = "Prix affichés en boutique.";
const MAX_BOARD_COMFORT = 8;

/** Composition « L'ardoise » (boulangerie) : mosaïque de photos, nom en très grand, tableau en feutrine. */
export function BoulangerieArdoise({ site, faqVariant }: { site: PublicSite; faqVariant: Extract<SectionDef, { type: "faq" }>["variant"] }) {
  const { hero, servicesOrMenu, socialProof, practicalInfo, focalPoints, highlights } = site.config;
  // La photo de couverture n'est jamais répétée plus bas.
  const gallery = site.config.gallery.filter((photo) => photo.url !== hero.heroImage);
  const week = openWeekFor(site);
  const parsed = parseHours(practicalInfo.hours);
  const sentence = parsed.ok ? hoursSentence(parsed.week) : null;
  const rows = parsed.ok ? hoursRows(parsed.week) : null;
  const hasPrice = servicesOrMenu.some((item) => item.price);
  const dense = servicesOrMenu.length > MAX_BOARD_COMFORT;
  const callLabel = hero.ctaLink.startsWith("tel:") ? "Appeler" : hero.ctaText;

  const mosaic = gallery.length >= 2;
  const side = mosaic ? gallery.slice(0, 2) : [];
  const rest = mosaic ? gallery.slice(2) : gallery;
  // Grille pleine : 3 photos (1 large + 2), ou 6 (deux rangées) ; jamais de case vide.
  const shop = rest.length >= 6 ? rest.slice(0, 6) : rest.length >= 3 ? rest.slice(0, 3) : [];

  const showReviews = socialProof.reviewCount > 0;
  const repeated = highlights && highlights.length >= 2 ? highlights : null;
  const quote = pickFeaturedQuote(socialProof.featuredReviews);

  return (
    <div className="cmp-d">
      <div className="cmp-d-top">
        <div className="cmp-d-photos" data-mosaic={mosaic ? "true" : undefined}>
          <figure>
            <Photo
              src={hero.heroImage}
              alt={hero.heroImageAlt ?? site.name}
              sizes="(min-width: 900px) 55vw, 100vw"
              priority
              style={focalStyle({ focalPoints }, hero.heroImage)}
            />
          </figure>
          {mosaic && (
            <div className="cmp-d-side">
              {side.map((photo) => (
                <figure key={photo.url}>
                  <Photo src={photo.url} alt={photo.alt} sizes="(min-width: 900px) 25vw, 40vw" style={focalStyle({ focalPoints }, photo.url)} />
                </figure>
              ))}
            </div>
          )}
        </div>
        <div className="cmp-d-text">
          <h1 className="a-heading cmp-d-name" style={{ "--cmp-scale": nameScale(splitName(site.name)) } as React.CSSProperties}>{site.name}</h1>
          <p className="cmp-d-lead">{hero.headline}</p>
          {hero.subheadline && <p className="cmp-d-sublead">{hero.subheadline}</p>}
          {week && <SalonStatus week={week} variant="d" />}
          <div id="salon-actions" className="cmp-d-actions">
            <a href={hero.ctaLink} data-track={trackFor(hero.ctaLink)} className="cmp-d-btn cmp-d-btn-main">
              {callLabel}
            </a>
            <DirectionsLink address={practicalInfo.address} className="cmp-d-btn cmp-d-btn-alt">
              Itinéraire
            </DirectionsLink>
          </div>
        </div>
      </div>

      <div className="cmp-d-wrap">
        <section className="cmp-d-two" data-solo={showReviews ? undefined : "true"}>
          <div>
            <h2 className="a-heading">Au comptoir</h2>
            <div className="cmp-d-board" data-dense={dense ? "true" : undefined}>
              <ul>
                {servicesOrMenu.map((item, index) => (
                  <li key={`${index}-${item.name}`}>
                    <div>
                      <h3>{item.name}</h3>
                      {item.description && <p>{item.description}</p>}
                    </div>
                    {item.price && <b className="cmp-d-price">{item.price}</b>}
                  </li>
                ))}
              </ul>
            </div>
            {!hasPrice && <p className="cmp-note">{BAKERY_NO_PRICE_NOTE}</p>}
          </div>
          {showReviews && (
            <div>
              <h2 className="a-heading">{repeated ? "Ce que les clients répètent" : "Ce qu'en disent les clients"}</h2>
              {repeated && (
                <>
                  <p className="cmp-d-sub">Relevé dans les avis Google.</p>
                  <ul className="cmp-d-named">
                    {repeated.map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ul>
                </>
              )}
              {quote && (
                <figure className="cmp-d-quote">
                  <blockquote>{quote.text}</blockquote>
                  <figcaption>{quote.author}</figcaption>
                </figure>
              )}
              <p className="cmp-d-proof">
                <strong>{ratingFr(socialProof.rating)} / 5</strong> sur {socialProof.reviewCount.toLocaleString("fr-FR")} avis Google
              </p>
            </div>
          )}
        </section>

        {shop.length > 0 && (
          <section aria-labelledby="cmp-d-boutique">
            <h2 id="cmp-d-boutique" className="a-heading">
              À la boutique
            </h2>
            <div className="cmp-d-grid">
              {shop.map((photo) => (
                <figure key={photo.url}>
                  <Photo src={photo.url} alt={photo.alt} sizes="(min-width: 900px) 40vw, 50vw" style={focalStyle({ focalPoints }, photo.url)} />
                </figure>
              ))}
            </div>
          </section>
        )}

        <section id="horaires" className="cmp-d-two cmp-d-info">
          <div>
            <h2 className="a-heading">Horaires</h2>
            {sentence ? (
              <p className="cmp-d-hours">
                {sentence.lead}, <span className="cmp-d-nowrap">{sentence.hours}</span>
                {sentence.closed && <small>{sentence.closed}</small>}
              </p>
            ) : rows ? (
              <SalonHours rows={rows} kind="table" />
            ) : (
              <ul className="cmp-a-rawhours">
                {practicalInfo.hours.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>
          <div className="cmp-d-addr">
            <b>Adresse</b>
            <address>{practicalInfo.address}</address>
            <DirectionsLink address={practicalInfo.address} className="cmp-a-link">
              Ouvrir dans Maps
            </DirectionsLink>
          </div>
        </section>
      </div>
      <CompositionFaq site={site} variant={faqVariant} wrapClassName="cmp-d-wrap cmp-d-faq" />
    </div>
  );
}
