import type { SectionDef, SiteConfig } from "@/lib/site-config";

import { StarIcon } from "../icons";
import { numberFr, Section, SectionTitle } from "./common";

type Variant = Extract<SectionDef, { type: "testimonials" }>["variant"];
type Reviews = SiteConfig["socialProof"]["featuredReviews"];

function Stars({ rating }: { rating: number }) {
  const percent = Math.max(0, Math.min(100, (rating / 5) * 100));
  return (
    <span className="relative inline-flex" role="img" aria-label={`${numberFr.format(rating)} sur 5`}>
      <span className="flex text-ink/25">
        {Array.from({ length: 5 }, (_, i) => (
          <StarIcon key={i} className="size-5" />
        ))}
      </span>
      <span className="absolute inset-0 flex overflow-hidden text-amber-500" style={{ width: `${percent}%` }}>
        {Array.from({ length: 5 }, (_, i) => (
          <StarIcon key={i} className="size-5 shrink-0" />
        ))}
      </span>
    </span>
  );
}

function Review({ review, large = false }: { review: Reviews[number]; large?: boolean }) {
  return (
    <figure className="h-full rounded-a-lg border border-line bg-surface p-5">
      <blockquote className={large ? "a-heading text-2xl text-pretty sm:text-3xl" : "text-pretty"}>« {review.text} »</blockquote>
      <figcaption className="mt-3 text-sm font-semibold text-muted">{review.author}</figcaption>
    </figure>
  );
}

export function TestimonialsSection({ proof, variant }: { proof: SiteConfig["socialProof"]; variant: Variant }) {
  const reviews = proof.featuredReviews;
  const first = reviews[0];
  if (!first) return null;
  return (
    <Section id="avis">
      <SectionTitle>Ils nous recommandent</SectionTitle>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <Stars rating={proof.rating} />
        <span className="font-semibold">{numberFr.format(proof.rating)}/5</span>
        <span className="text-muted">· {proof.reviewCount.toLocaleString("fr-FR")} avis Google</span>
      </div>
      {variant === "single-highlight" ? (
        <div className="mt-8 max-w-3xl">
          <Review review={first} large />
        </div>
      ) : variant === "carousel" ? (
        // Mobile : une carte à la fois, chacune à la hauteur de son avis (pas de grand vide sous un avis court).
        // Dès md, deux cartes côte à côte : mêmes hauteurs, comme une grille.
        <div
          role="region"
          aria-label="Avis, faire défiler horizontalement"
          tabIndex={0}
          className="a-scroller mt-8 items-start md:items-stretch"
        >
          {reviews.map((review) => (
            <div key={`${review.author}-${review.text.slice(0, 20)}`}>
              <Review review={review} />
            </div>
          ))}
        </div>
      ) : (
        <ul className="mt-8 grid gap-[var(--a-gap)] sm:grid-cols-2 lg:grid-cols-3">
          {reviews.map((review) => (
            <li key={`${review.author}-${review.text.slice(0, 20)}`}>
              <Review review={review} />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
