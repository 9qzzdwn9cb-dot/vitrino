import type { SiteConfig } from "@/lib/site-config";

type Banner = NonNullable<SiteConfig["flashBanner"]>;

/**
 * Couleurs par type, contraste >= 4,5:1 (WCAG AA) :
 *  - info : encre sur fond de page inversé (tokens d'archétype, déjà validés AA) ;
 *  - urgent : blanc sur rouge foncé (#991b1b, ~8:1) ;
 *  - closure : brun très foncé sur ambre clair (#451a03 sur #fde68a, ~11:1).
 */
const STYLES: Record<Banner["kind"], { box: string; prefix: string }> = {
  info: { box: "bg-ink text-page", prefix: "Information" },
  urgent: { box: "bg-red-800 text-white", prefix: "Urgent" },
  closure: { box: "bg-amber-200 text-amber-950", prefix: "Fermeture" },
};

/** Bande fine en haut de page ; le choix d'afficher ou non est fait par l'appelant (dates). */
export function FlashBanner({ banner }: { banner: Banner }) {
  const style = STYLES[banner.kind];
  return (
    <div role="status" className={`${style.box} px-4 py-2 text-center text-sm font-medium text-balance`}>
      <span className="sr-only">{style.prefix} : </span>
      {banner.text}
    </div>
  );
}
