import type { ReactNode } from "react";

export const numberFr = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });

/** Conteneur d'une section v2 : largeur, rythme vertical issu de l'archétype. */
export function Section({ id, children, className = "" }: { id?: string; children: ReactNode; className?: string }) {
  return (
    <section id={id} className={`mx-auto max-w-5xl px-4 py-[var(--a-space)] ${className}`}>
      {children}
    </section>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return <h2 className="a-heading text-3xl text-balance sm:text-4xl">{children}</h2>;
}

/** Numéro de téléphone cliquable (tel:) déduit du site, s'il existe. */
export function phoneOf(ctaLink: string, contact: string): { href: string; label: string } | null {
  const e164 = ctaLink.startsWith("tel:") ? ctaLink.slice(4) : contact.startsWith("+") ? contact : null;
  if (!e164) return null;
  const fr = /^\+33([1-9])(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(e164);
  return { href: `tel:${e164}`, label: fr ? `0${fr.slice(1).join(" ")}` : e164 };
}
