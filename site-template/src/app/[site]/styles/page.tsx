import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";

import { SiteShell } from "@/components/site/site-shell";
import { SiteSections } from "@/components/site/v2/render";
import { ARCHETYPE_TOKENS } from "@/lib/archetypes";
import { ROOT_KEY } from "@/lib/host";
import { buildSections, type VariantPicks } from "@/lib/layout";
import { addDays, isBannerActive, parisToday } from "@/lib/flash-banner";
import { openWeekFor } from "@/lib/open-week";
import { resolveSite } from "@/lib/resolve";
import {
  ARCHETYPES,
  FLASH_BANNER_KINDS,
  MIN_FAQ_ITEMS,
  SECTION_VARIANTS,
  siteConfigSchema,
  type Archetype,
  type SiteConfig,
} from "@/lib/site-config";
import type { PublicSite } from "@/lib/site";

/**
 * Page de comparaison des archétypes et variantes, LOCALE UNIQUEMENT (404 en production).
 * Construit une config v2 en mémoire à partir du contenu réel du site, validée par
 * le même schéma que le site public. Aucune écriture en base.
 */
export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

export const metadata: Metadata = {
  title: "Comparaison des styles",
  robots: { index: false, follow: false },
};

type Search = Record<string, string | string[] | undefined>;
const PICK_KEYS = ["header", "hero", "catalog", "gallery", "testimonials", "faq"] as const;

type BannerKind = (typeof FLASH_BANNER_KINDS)[number];

const DEMO_BANNER_TEXT: Record<BannerKind, string> = {
  info: "Nouveau : retrouvez toutes nos prestations sur cette page.",
  urgent: "Fermeture exceptionnelle ce soir à 18 h, merci de votre compréhension.",
  closure: "Fermé pour congés du lundi au vendredi, réouverture la semaine prochaine.",
};

/** FAQ de démonstration, utilisée seulement si le site n'en a pas assez. */
const DEMO_FAQ = [
  { question: "Faut-il prendre rendez-vous ?", answer: "Vous pouvez passer sans rendez-vous aux heures d'ouverture ; pour un horaire précis, appelez-nous." },
  { question: "Quels moyens de paiement acceptez-vous ?", answer: "Carte bancaire, espèces et chèques." },
  { question: "Où vous trouver ?", answer: "L'adresse et l'itinéraire figurent dans la section Infos pratiques." },
];

const DEMO_QUOTE_SERVICES = ["Prestation 1", "Prestation 2"];

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function pick<T extends string>(allowed: readonly T[], value: string | undefined): T | undefined {
  return allowed.find((candidate) => candidate === value);
}

function href(archetype: Archetype, picks: VariantPicks, banner?: BannerKind): string {
  const query = new URLSearchParams({ archetype });
  for (const key of PICK_KEYS) {
    const value = picks[key];
    if (value) query.set(key, value);
  }
  if (banner) query.set("banner", banner);
  return `?${query.toString()}`;
}

function Chip({ to, active, children }: { to: string; active: boolean; children: React.ReactNode }) {
  return (
    <a
      href={to}
      aria-current={active ? "true" : undefined}
      className={`rounded-full border px-3 py-1.5 ${active ? "border-white bg-white text-neutral-900" : "border-white/40 text-white hover:border-white"}`}
    >
      {children}
    </a>
  );
}

async function StylesContent({ params, searchParams }: { params: PageProps<"/[site]/styles">["params"]; searchParams: Promise<Search> }) {
  const resolved = await resolveSite((await params).site, "/styles");
  if (resolved?.kind !== "site") notFound();
  const search = await searchParams;

  const archetype: Archetype = pick(ARCHETYPES, one(search.archetype)) ?? "artisanal-warm";
  const picks: VariantPicks = {
    header: pick(SECTION_VARIANTS.header, one(search.header)),
    hero: pick(SECTION_VARIANTS.hero, one(search.hero)),
    catalog: pick(SECTION_VARIANTS.catalog, one(search.catalog)),
    gallery: pick(SECTION_VARIANTS.gallery, one(search.gallery)),
    testimonials: pick(SECTION_VARIANTS.testimonials, one(search.testimonials)),
    faq: pick(SECTION_VARIANTS.faq, one(search.faq)),
  };
  const bannerKind = pick(FLASH_BANNER_KINDS, one(search.banner));
  if (bannerKind) picks.banner = true;

  const base = resolved.site.config;
  const demoBanner = bannerKind
    ? { text: DEMO_BANNER_TEXT[bannerKind], kind: bannerKind, startsOn: null, endsOn: addDays(parisToday(new Date()), 3) }
    : base.flashBanner;
  const hasOwnFaq = (base.faq?.length ?? 0) >= MIN_FAQ_ITEMS;
  const candidate: SiteConfig = {
    ...base,
    archetype,
    flashBanner: demoBanner,
    faq: picks.faq && !hasOwnFaq ? DEMO_FAQ : base.faq,
    quoteRequest: base.quoteRequest ?? { services: DEMO_QUOTE_SERVICES },
    sections: buildSections({ ...base, flashBanner: demoBanner, faq: picks.faq && !hasOwnFaq ? DEMO_FAQ : base.faq }, archetype, { ...picks, quote: true }),
  };
  const parsed = siteConfigSchema.safeParse(candidate);
  const site: PublicSite = {
    ...resolved.site,
    quoteState: "preview",
    hibernating: false,
    bannerActive: parsed.success && !!candidate.flashBanner && isBannerActive(candidate.flashBanner, new Date()),
    config: parsed.success ? parsed.data : { ...base, archetype: null, sections: null, flashBanner: null, faq: null, quoteRequest: null },
  };

  return (
    <>
      <div className="bg-neutral-900 p-3 text-sm text-white">
        <p className="font-semibold">Comparaison des styles (local, non indexé)</p>
        <nav aria-label="Archétypes" className="mt-2 flex flex-wrap gap-2">
          {ARCHETYPES.map((name) => (
            <Chip key={name} to={href(name, picks, bannerKind)} active={name === archetype}>
              {ARCHETYPE_TOKENS[name].label}
            </Chip>
          ))}
        </nav>
        {PICK_KEYS.map((key) => (
          <nav key={key} aria-label={`Variante : ${key}`} className="mt-2 flex flex-wrap items-center gap-2">
            <span className="w-24 shrink-0 text-white/70">{key}</span>
            <Chip to={href(archetype, { ...picks, [key]: undefined }, bannerKind)} active={!picks[key]}>
              par défaut
            </Chip>
            {SECTION_VARIANTS[key].map((variant) => (
              <Chip key={variant} to={href(archetype, { ...picks, [key]: variant }, bannerKind)} active={picks[key] === variant}>
                {variant}
              </Chip>
            ))}
          </nav>
        ))}
        <nav aria-label="Bandeau de démonstration" className="mt-2 flex flex-wrap items-center gap-2">
          <span className="w-24 shrink-0 text-white/70">banner</span>
          <Chip to={href(archetype, picks)} active={!bannerKind}>
            aucun
          </Chip>
          {FLASH_BANNER_KINDS.map((kind) => (
            <Chip key={kind} to={href(archetype, picks, kind)} active={bannerKind === kind}>
              {kind}
            </Chip>
          ))}
        </nav>
        <p className="mt-2 text-white/70">
          Pastille Ouvert/Fermé : {openWeekFor(site) ? "affichée (horaires compris, aucun bandeau de fermeture actif)" : "masquée (horaires non compris ou bandeau de fermeture actif)"}
        </p>
        {!parsed.success && (
          <p role="status" className="mt-2 text-amber-300">
            Configuration refusée par le schéma : {parsed.error.issues.map((issue) => issue.message).join(" ; ")}
          </p>
        )}
      </div>
      <SiteShell site={site} trackVisits={false}>
        <SiteSections site={site} />
      </SiteShell>
    </>
  );
}

export default function StylesPage({ params, searchParams }: PageProps<"/[site]/styles">) {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <Suspense fallback={null}>
      <StylesContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}
