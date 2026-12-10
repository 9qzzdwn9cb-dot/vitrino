import { trackFor } from "@/lib/click-kind";
import { hoursRows, hoursSentence, nameScale, pickFeaturedQuote, ratingFr, splitName } from "@/lib/compositions";
import { focalStyle } from "@/lib/focal";
import { openWeekFor } from "@/lib/open-week";
import { parseHours } from "@/lib/opening-hours";
import type { SectionDef } from "@/lib/site-config";
import type { PublicSite } from "@/lib/site";

import { phoneOf } from "../v2/common";
import { Photo } from "../photo";
import { SalonStatus } from "./live";
import { CompositionFaq, DirectionsLink } from "./parts";

const BAKERY_NO_PRICE_NOTE = "Prix affichés en boutique.";

/** Composition « La mie » (boulangerie) : photo plein écran, bande claire posée dessus, bloc d'avis, bande ardoise. */
export function BoulangerieMie({ site, faqVariant }: { site: PublicSite; faqVariant: Extract<SectionDef, { type: "faq" }>["variant"] }) {
  const { hero, servicesOrMenu, gallery, socialProof, practicalInfo, legal, focalPoints, highlights } = site.config;
  const phone = phoneOf(hero.ctaLink, legal.contact);
  const week = openWeekFor(site);
  const parsed = parseHours(practicalInfo.hours);
  const sentence = parsed.ok ? hoursSentence(parsed.week) : null;
  const rows = parsed.ok ? hoursRows(parsed.week) : null;
  const hasPrice = servicesOrMenu.some((item) => item.price);
  const callLabel = hero.ctaLink.startsWith("tel:") ? "Appeler" : hero.ctaText;

  // Photo à côté des produits : la 1re image de produit, sinon la 1re de la galerie (alors retirée de la bande).
  const productImage = servicesOrMenu.find((item) => item.image)?.image ?? null;
  const sidePhoto = productImage ? { url: productImage, alt: "" } : (gallery[0] ?? null);
  const strip = productImage ? gallery.filter((photo) => photo.url !== productImage) : gallery.slice(1);
  const showStrip = strip.length >= 2;

  const showReviews = socialProof.reviewCount > 0;
  const repeated = highlights && highlights.length >= 2 ? highlights : null;
  const quote = pickFeaturedQuote(socialProof.featuredReviews);

  return (
    <div className="cmp-e">
      <div className="cmp-e-hero">
        <Photo
          src={hero.heroImage}
          alt={hero.heroImageAlt ?? site.name}
          sizes="100vw"
          priority
          style={focalStyle({ focalPoints }, hero.heroImage)}
          className="cmp-e-cover"
        />
        <div className="cmp-e-band">
          <h1 className="a-heading cmp-e-name" style={{ "--cmp-scale": nameScale(splitName(site.name)) } as React.CSSProperties}>{site.name}</h1>
          <p className="cmp-e-lead">{hero.headline}</p>
          {week && <SalonStatus week={week} variant="e" />}
          <div id="salon-actions" className="cmp-e-cta">
            <a href={hero.ctaLink} data-track={trackFor(hero.ctaLink)} className="cmp-e-btn cmp-e-btn-main">
              {callLabel}
            </a>
            <DirectionsLink address={practicalInfo.address} className="cmp-e-btn cmp-e-btn-alt">
              Itinéraire
            </DirectionsLink>
          </div>
        </div>
      </div>

      <div className="cmp-e-wrap">
        <section className="cmp-e-two" data-solo={sidePhoto ? undefined : "true"}>
          <div>
            <h2 className="a-heading">Ce qu&apos;on cuit</h2>
            <div className="cmp-e-bake">
              {servicesOrMenu.map((item, index) => (
                <article key={`${index}-${item.name}`}>
                  <h3>{item.name}</h3>
                  {item.description && <p>{item.description}</p>}
                  {item.price && <b className="cmp-e-price">{item.price}</b>}
                </article>
              ))}
            </div>
            {!hasPrice && <p className="cmp-note">{BAKERY_NO_PRICE_NOTE}</p>}
          </div>
          {sidePhoto && (
            <figure className="cmp-e-bake-photo">
              <Photo src={sidePhoto.url} alt={sidePhoto.alt} sizes="(min-width: 900px) 40vw, 100vw" style={focalStyle({ focalPoints }, sidePhoto.url)} />
            </figure>
          )}
        </section>
      </div>

      {showReviews && (
        <section className="cmp-e-said" aria-labelledby="cmp-e-avis">
          <div className="cmp-e-wrap">
            <h2 id="cmp-e-avis" className="sr-only">
              Ce qu&apos;en disent les clients
            </h2>
            {quote && (
              <figure>
                <blockquote>{quote.text}</blockquote>
                <figcaption className="cmp-e-author">{quote.author}</figcaption>
              </figure>
            )}
            <p className="cmp-e-who">
              <b>{ratingFr(socialProof.rating)} / 5</b> sur {socialProof.reviewCount.toLocaleString("fr-FR")} avis Google
            </p>
            {repeated && (
              <ul className="cmp-e-words" aria-label="Ce que les clients répètent dans leurs avis Google">
                {repeated.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      {showStrip && (
        <section className="cmp-e-shop" aria-labelledby="cmp-e-boutique">
          <div className="cmp-e-wrap">
            <h2 id="cmp-e-boutique" className="a-heading">
              La boutique
            </h2>
          </div>
          <div className="cmp-e-strip" role="region" aria-label="Photos de la boutique, faire défiler horizontalement" tabIndex={0}>
            {strip.map((photo) => (
              <figure key={photo.url}>
                <Photo src={photo.url} alt={photo.alt} sizes="(min-width: 900px) 30vw, 66vw" style={focalStyle({ focalPoints }, photo.url)} />
              </figure>
            ))}
          </div>
        </section>
      )}

      <CompositionFaq site={site} variant={faqVariant} wrapClassName="cmp-e-wrap cmp-e-faq" />

      <section id="horaires" className="cmp-e-info" aria-labelledby="cmp-e-info-titre">
        <div className="cmp-e-wrap">
          <h2 id="cmp-e-info-titre" className="a-heading">
            Passer nous voir
          </h2>
          <dl className="cmp-e-rows">
            <div>
              <dt>Horaires</dt>
              <dd>
                {sentence ? (
                  <>
                    {sentence.lead}
                    <br />
                    {sentence.hours}
                    {sentence.closed && <small>{sentence.closed}</small>}
                  </>
                ) : rows ? (
                  <ul className="cmp-e-lines">
                    {rows.map((row) => (
                      <li key={row.day}>
                        {row.day} : {row.long}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <ul className="cmp-e-lines">
                    {practicalInfo.hours.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                )}
              </dd>
            </div>
            <div>
              <dt>Adresse</dt>
              <dd>
                <address>{practicalInfo.address}</address>
                <DirectionsLink address={practicalInfo.address} className="cmp-e-link">
                  Ouvrir dans Maps
                </DirectionsLink>
              </dd>
            </div>
            {phone && (
              <div>
                <dt>Téléphone</dt>
                <dd>
                  <a href={phone.href} data-track="CALL" className="cmp-e-link">
                    {phone.label}
                  </a>
                </dd>
              </div>
            )}
          </dl>
        </div>
      </section>
    </div>
  );
}
