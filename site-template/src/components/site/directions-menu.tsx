import { directionLinks } from "@/lib/directions";

/**
 * Menu « Itinéraire » natif (<details>, sans JS) + bouton d'enregistrement du contact.
 * `variant` : classes propres à chaque rendu (v1 sobre, v2 tokens d'archétype).
 * `compact` : sans marge haute, menu ouvert vers le haut (pour le héros, qui peut rogner le menu).
 */
export function DirectionsMenu({ address, showVcard, variant, compact = false }: { address: string; showVcard: boolean; variant: "v1" | "v2"; compact?: boolean }) {
  const v2 = variant === "v2";
  const link = v2
    ? "block rounded-a px-3 py-2 text-brand-text hover:bg-surface focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-current"
    : "block rounded-lg px-3 py-2 text-brand hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-brand";
  const button = v2
    ? "cursor-pointer list-none rounded-a-lg border border-line bg-surface px-4 py-2 font-semibold text-ink select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
    : "cursor-pointer list-none rounded-xl border border-neutral-300 bg-neutral-50 px-4 py-2 font-semibold select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand";
  const side = compact ? "bottom-full mb-2" : "mt-2";
  const panel = v2
    ? `absolute left-0 z-10 ${side} min-w-48 rounded-a-lg border border-line bg-[var(--a-page)] p-1 shadow-lg`
    : `absolute left-0 z-10 ${side} min-w-48 rounded-xl border border-neutral-200 bg-white p-1 shadow-lg`;
  return (
    <div className={`${compact ? "" : "mt-3 "}flex flex-wrap items-start gap-3`}>
      <details className="group relative">
        <summary className={button}>Itinéraire →</summary>
        <ul className={panel}>
          {directionLinks(address).map((item) => (
            <li key={item.id}>
              <a href={item.href} data-track="DIRECTIONS" target="_blank" rel="noopener noreferrer" className={link}>
                {item.label}
                <span className="sr-only"> (nouvel onglet)</span>
              </a>
            </li>
          ))}
        </ul>
      </details>
      {showVcard && (
        <a href="/contact.vcf" download className={`${button} inline-block`}>
          Enregistrer le contact
        </a>
      )}
    </div>
  );
}
