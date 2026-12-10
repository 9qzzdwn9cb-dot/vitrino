import type { SectionDef, SiteConfig } from "@/lib/site-config";

import { focalStyle, type FocalPoints } from "@/lib/focal";
import { groupCatalog } from "@/lib/catalog-groups";
import { ProductName } from "@/components/site/product-name";
import { Photo } from "../photo";
import { Section, SectionTitle } from "./common";

type Variant = Extract<SectionDef, { type: "catalog" }>["variant"];
type Items = SiteConfig["servicesOrMenu"];


function PriceList({ items }: { items: Items }) {
  return (
    <ul className="mt-8 grid gap-x-12 sm:grid-cols-2">
      {items.map((item, i) => (
        <li key={`${i}-${item.name}`} className="border-b border-line py-4">
          <div className="flex items-baseline gap-3">
            <h3 className="font-semibold"><ProductName name={item.name} priceShown={Boolean(item.price)} refClassName="text-muted" /></h3>
            {item.price && (
              <>
                <span aria-hidden className="min-w-4 flex-1 translate-y-[-0.2em] border-b border-dotted border-muted/60" />
                <span className="shrink-0 font-semibold text-brand-text">{item.price}</span>
              </>
            )}
          </div>
          {item.description && <p className="mt-1 text-sm text-muted">{item.description}</p>}
        </li>
      ))}
    </ul>
  );
}

type Item = Items[number];

/** `sizes` : 100vw sous 640 px en grille plate, 80vw dans la rangée défilante. */
function ProductCard({ item, Heading, mobileWidth, focalPoints }: { item: Item; Heading: "h3" | "h4"; mobileWidth: "100vw" | "80vw"; focalPoints?: FocalPoints | null }) {
  return (
    <>
      <Photo src={item.image ?? ""} alt="" sizes={`(min-width: 1024px) 336px, (min-width: 640px) 50vw, ${mobileWidth}`} style={focalStyle({ focalPoints }, item.image)} className="aspect-[4/3] w-full object-cover" />
      <div className="p-4">
        <div className="flex items-baseline justify-between gap-3">
          <Heading className="font-semibold"><ProductName name={item.name} priceShown={Boolean(item.price)} refClassName="text-muted" /></Heading>
          {item.price && <span className="shrink-0 font-semibold text-brand-text">{item.price}</span>}
        </div>
        {item.description && <p className="mt-1 text-sm text-muted">{item.description}</p>}
      </div>
    </>
  );
}

const CARD = "overflow-hidden rounded-a-lg border border-line bg-surface";

function PhotoCards({ items, focalPoints }: { items: Items; focalPoints?: FocalPoints | null }) {
  const withImage = items.filter((item) => item.image);
  const rest = items.filter((item) => !item.image);
  const groups = groupCatalog(withImage);
  return (
    <>
      {groups ? (
        <>
          <nav aria-label="Occasions" className="mt-8">
            <ul className="a-chips -mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
              {groups.map((group) => (
                <li key={group.key} className="shrink-0">
                  <a
                    href={`#catalogue-${group.key}`}
                    className="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-sm font-semibold whitespace-nowrap hover:border-current"
                  >
                    {group.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          {groups.map((group) => (
            <section key={group.key} id={`catalogue-${group.key}`} aria-labelledby={`catalogue-${group.key}-titre`} className="mt-8 scroll-mt-28">
              <h3 id={`catalogue-${group.key}-titre`} className="a-heading text-xl">
                {group.label} <span className="text-base font-normal text-muted">({group.items.length})</span>
              </h3>
              {/* Zone défilante sur mobile : focusable au clavier, liste conservée, pas de landmark en plus. */}
              <ul tabIndex={0} aria-labelledby={`catalogue-${group.key}-titre`} className="a-cards-scroller mt-4">
                {group.items.map((item, i) => (
                  <li key={`${i}-${item.name}`} className={CARD}>
                    <ProductCard item={item} Heading="h4" mobileWidth="80vw" focalPoints={focalPoints} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      ) : (
        <ul className="mt-8 grid gap-[var(--a-gap)] sm:grid-cols-2 lg:grid-cols-3">
          {withImage.map((item, i) => (
            <li key={`${i}-${item.name}`} className={CARD}>
              <ProductCard item={item} Heading="h3" mobileWidth="100vw" focalPoints={focalPoints} />
            </li>
          ))}
        </ul>
      )}
      {rest.length > 0 && <PriceList items={rest} />}
    </>
  );
}

/** 3 piliers maximum (3 premiers éléments, sans prix) ; le reste en liste. */
function Pillars({ items }: { items: Items }) {
  const pillars = items.slice(0, 3);
  const rest = items.slice(3);
  return (
    <>
      <ul className="mt-8 grid gap-[var(--a-gap)] md:grid-cols-3">
        {pillars.map((item, i) => (
          <li key={`${i}-${item.name}`} className="rounded-a-lg border border-line bg-surface p-5">
            <h3 className="text-lg font-semibold"><ProductName name={item.name} priceShown={false} refClassName="text-muted" /></h3>
            {item.description && <p className="mt-2 text-muted">{item.description}</p>}
          </li>
        ))}
      </ul>
      {rest.length > 0 && (
        <ul className="mt-6 grid gap-x-12 sm:grid-cols-2">
          {rest.map((item, i) => (
            <li key={`${i}-${item.name}`} className="border-b border-line py-3">
              <h3 className="font-semibold"><ProductName name={item.name} priceShown={false} refClassName="text-muted" /></h3>
              {item.description && <p className="mt-1 text-sm text-muted">{item.description}</p>}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function CatalogSection({ items, variant, title, focalPoints }: { items: Items; variant: Variant; title: string; focalPoints?: FocalPoints | null }) {
  return (
    <Section id="services">
      <SectionTitle>{title}</SectionTitle>
      {variant === "photo-cards" ? <PhotoCards items={items} focalPoints={focalPoints} /> : variant === "service-pillars" ? <Pillars items={items} /> : <PriceList items={items} />}
    </Section>
  );
}
