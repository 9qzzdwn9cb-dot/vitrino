import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { SiteShell } from "@/components/site/site-shell";
import { ROOT_KEY } from "@/lib/host";
import { resolveLayout } from "@/lib/layout";
import { findPage, reviewsPageVisible, type ReviewsPage } from "@/lib/pages";
import { normalizeRequestPath } from "@/lib/redirects";
import { publicSiteUrl } from "@/lib/public-url";
import { resolveSite, siteRobots } from "@/lib/resolve";
import type { PublicSite } from "@/lib/site";

type Props = { params: Promise<{ site: string; path: string[] }> };

// Cache Components exige au moins un paramètre connu au build : la racine (qui répond 404 ici).
// Les pages des sites clients sont rendues à la première visite puis servies depuis le cache.
export async function generateStaticParams() {
  return [{ site: ROOT_KEY, path: ["avis"] }];
}

/** Sous-page demandée -> page du site, ou null (404). Les routes statiques (mentions-legales, devis…) passent avant. */
async function loadPage(siteKey: string, segments: string[]) {
  const path = normalizeRequestPath(`/${segments.join("/")}`);
  if (path === null) return null;
  const resolved = await resolveSite(siteKey, path);
  if (resolved?.kind !== "site") return null;
  const { site } = resolved;
  const page = findPage(site.config.pages, path);
  if (!page || !reviewsPageVisible(site.status, site.plan, site.hibernating)) return null;
  return { site, page };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { site: siteKey, path } = await params;
  const loaded = await loadPage(siteKey, path);
  if (!loaded) return {};
  const { site, page } = loaded;
  return {
    title: `${page.title} — ${site.name}`,
    description: page.intro ?? undefined,
    robots: siteRobots(site, siteKey),
    alternates: { canonical: `${publicSiteUrl(site, siteKey)}/${page.slug}` },
  };
}

export default async function SubPage({ params }: Props) {
  const { site: siteKey, path } = await params;
  const loaded = await loadPage(siteKey, path);
  if (!loaded) notFound();
  return (
    <SiteShell site={loaded.site} trackVisits={false}>
      <ReviewsView site={loaded.site} page={loaded.page} />
    </SiteShell>
  );
}

/**
 * Page « Votre avis compte ». RÈGLE GOOGLE : tous les clients sont invités de la même façon, sans tri ni
 * question de satisfaction préalable (« review gating » interdit), ni contrepartie. Pas de JSON-LD d'avis tiers.
 */
function ReviewsView({ site, page }: { site: PublicSite; page: ReviewsPage }) {
  const v2 = resolveLayout(site.config).kind === "v2";
  const { rating, reviewCount, featuredReviews } = site.config.socialProof;
  const showRating = reviewCount > 0 && rating > 0;

  const heading = v2 ? "a-heading text-3xl text-ink" : "font-heading text-3xl font-bold text-neutral-900";
  const muted = v2 ? "text-muted" : "text-neutral-600";
  const card = v2 ? "rounded-a-lg border border-line bg-surface p-5" : "rounded-2xl border border-black/10 bg-white p-5";
  const button = v2 ? "rounded-a-button" : "rounded-full";

  return (
    <article className="mx-auto max-w-2xl space-y-8 px-4 py-12">
      <header className="space-y-3">
        <h1 className={heading}>{page.title}</h1>
        {page.intro && <p className={`text-lg ${muted}`}>{page.intro}</p>}
        {showRating && (
          <p className={muted}>
            <span className="font-semibold">{rating.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}/5</span> sur{" "}
            {reviewCount.toLocaleString("fr-FR")} avis Google
          </p>
        )}
      </header>

      <a
        href={page.googleReviewUrl}
        target="_blank"
        rel="noopener noreferrer"
        className={`flex min-h-14 w-full items-center justify-center bg-brand px-6 py-3 text-center text-lg font-semibold text-brand-contrast shadow-lg hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-current ${button}`}
      >
        Laisser un avis sur Google
      </a>

      {featuredReviews.length > 0 && (
        <section aria-labelledby="avis-recents" className="space-y-4">
          <h2 id="avis-recents" className={v2 ? "a-heading text-xl text-ink" : "font-heading text-xl font-bold text-neutral-900"}>
            Ce que disent nos clients
          </h2>
          <ul className="space-y-4">
            {featuredReviews.map((review, i) => (
              <li key={`${i}-${review.author}`} className={card}>
                <blockquote className={muted}>{review.text}</blockquote>
                <p className={`mt-2 text-sm font-semibold ${v2 ? "text-ink" : "text-neutral-900"}`}>{review.author}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p>
        <Link href="/" className={`underline underline-offset-4 ${muted}`}>
          Retour à l&apos;accueil
        </Link>
      </p>
    </article>
  );
}
