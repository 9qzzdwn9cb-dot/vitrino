import { focalStyle, type FocalPoints } from "@/lib/focal";
import type { SectionDef, SiteConfig } from "@/lib/site-config";

import { Photo } from "../photo";
import { Section, SectionTitle } from "./common";

type Variant = Extract<SectionDef, { type: "gallery" }>["variant"];
type Images = SiteConfig["gallery"];
type Focal = { focalPoints?: FocalPoints | null };

function Carousel({ images, focalPoints }: { images: Images } & Focal) {
  return (
    // tabIndex=0 : une zone qui défile doit être atteignable au clavier.
    <div role="region" aria-label="Photos, faire défiler horizontalement" tabIndex={0} className="a-scroller mt-8">
      {images.map((image, i) => (
        <figure key={`${i}-${image.url}`}>
          <Photo src={image.url} alt={image.alt} sizes="(min-width: 768px) 45vw, 85vw" style={focalStyle({ focalPoints }, image.url)} className="aspect-[4/3] w-full rounded-a-lg object-cover" />
        </figure>
      ))}
    </div>
  );
}

function Masonry({ images, focalPoints }: { images: Images } & Focal) {
  return (
    <ul className="mt-8 columns-2 gap-[var(--a-gap)] sm:columns-3 [&>li]:mb-[var(--a-gap)] [&>li]:break-inside-avoid">
      {images.map((image, i) => (
        <li key={`${i}-${image.url}`}>
          <Photo
            src={image.url}
            alt={image.alt}
            sizes="(min-width: 1024px) 336px, (min-width: 640px) 33vw, 50vw"
            style={focalStyle({ focalPoints }, image.url)}
            className={`w-full rounded-a object-cover ${i % 3 === 0 ? "aspect-[3/4]" : i % 3 === 1 ? "aspect-square" : "aspect-[4/3]"}`}
          />
        </li>
      ))}
    </ul>
  );
}

/** Paires gallery[0]/[1], [2]/[3]… ; une photo restante sans partenaire est ignorée. */
function BeforeAfter({ images, focalPoints }: { images: Images } & Focal) {
  const pairs: [Images[number], Images[number]][] = [];
  for (let i = 0; i + 1 < images.length; i += 2) {
    const before = images[i];
    const after = images[i + 1];
    if (before && after) pairs.push([before, after]);
  }
  return (
    <ul className="mt-8 grid gap-[var(--a-gap)] md:grid-cols-2">
      {pairs.map(([before, after], i) => (
        <li key={`${i}-${before.url}`} className="grid grid-cols-2 gap-2">
          {[
            { image: before, label: "Avant" },
            { image: after, label: "Après" },
          ].map(({ image, label }) => (
            <figure key={label}>
              <Photo src={image.url} alt={`${label} : ${image.alt}`} sizes="(min-width: 1024px) 250px, (min-width: 768px) 25vw, 50vw" style={focalStyle({ focalPoints }, image.url)} className="aspect-square w-full rounded-a object-cover" />
              <figcaption className="mt-1 text-sm font-semibold">{label}</figcaption>
            </figure>
          ))}
        </li>
      ))}
    </ul>
  );
}

export function GallerySection({ images, variant, focalPoints }: { images: Images; variant: Variant } & Focal) {
  if (images.length === 0) return null;
  return (
    <Section id="photos" className="!pt-0">
      <SectionTitle>En images</SectionTitle>
      {variant === "before-after" ? <BeforeAfter images={images} focalPoints={focalPoints} /> : variant === "masonry-grid" ? <Masonry images={images} focalPoints={focalPoints} /> : <Carousel images={images} focalPoints={focalPoints} />}
    </Section>
  );
}
