import type { ReactNode } from "react";
import type { SectionDef, SiteConfig } from "@/lib/site-config";

import { Section, SectionTitle } from "./common";

type Variant = Extract<SectionDef, { type: "faq" }>["variant"];
type Items = NonNullable<SiteConfig["faq"]>;

/** Données structurées schema.sorg FAQPage, sérialisées sans jamais pouvoir fermer la balise <script>. */
function faqJsonLd(items: Items): string {
  const data = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.question,
      acceptedAnswer: { "@type": "Answer", text: item.answer },
    })),
  };
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);
}

/** ``bare`` : section sans conteneur propre (insérée dans la grille d'une composition, qui fixe largeur et marges). */
export function FaqSection({
  items,
  variant,
  structuredData = true,
  bare = false,
}: { items: Items; variant: Variant; structuredData?: boolean; bare?: boolean }) {
  const Wrapper = bare ? BareSection : Section;
  return (
    <Wrapper id="faq">
      <SectionTitle>Questions fréquentes</SectionTitle>
      {variant === "accordion" ? (
        <div className="mt-8 max-w-3xl space-y-3">
          {items.map((item, i) => (
            <details key={`${i}-${item.question}`} className="group overflow-hidden rounded-a-lg border border-line">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 bg-surface px-5 py-4 font-semibold select-none">
                <span>{item.question}</span>
                <span aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-45 motion-reduce:transition-none">
                  +
                </span>
              </summary>
              <p className="px-5 py-4 text-pretty text-muted">{item.answer}</p>
            </details>
          ))}
        </div>
      ) : (
        <dl className="mt-8 max-w-3xl space-y-6">
          {items.map((item, i) => (
            <div key={`${i}-${item.question}`}>
              <dt className="font-semibold">{item.question}</dt>
              <dd className="mt-1 text-pretty text-muted">{item.answer}</dd>
            </div>
          ))}
        </dl>
      )}
      {structuredData && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faqJsonLd(items) }} />}
    </Wrapper>
  );
}

function BareSection({ id, children }: { id?: string; children: ReactNode }) {
  return <section id={id}>{children}</section>;
}
