import { DirectionsMenu } from "@/components/site/directions-menu";
import type { Slot } from "@/lib/opening-hours";
import type { SiteConfig } from "@/lib/site-config";

import { Section, SectionTitle } from "./common";
import { OpenStatus } from "./open-status";

export function PracticalInfoSection({ info, week }: { info: SiteConfig["practicalInfo"]; week: Slot[][] | null }) {
  return (
    <Section id="infos">
      <SectionTitle>Infos pratiques</SectionTitle>
      <div className="mt-8 grid gap-8 sm:grid-cols-2">
        <div>
          <h3 className="font-semibold">Horaires</h3>
          {week && <OpenStatus week={week} hidden={false} className="mt-2" />}
          <ul className="mt-2 space-y-1 text-muted">
            {info.hours.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="font-semibold">Adresse</h3>
          <address className="mt-2 text-muted not-italic">{info.address}</address>
          <DirectionsMenu address={info.address} showVcard={info.address.trim().length > 0} variant="v2" />
        </div>
      </div>
      {/* Carte à la demande : pas de requête Google tant que le visiteur ne l'ouvre pas. */}
      <details className="group mt-8 overflow-hidden rounded-a-lg border border-line">
        <summary className="cursor-pointer list-none bg-surface px-5 py-4 font-semibold select-none">
          <span className="group-open:hidden">Afficher la carte</span>
          <span className="hidden group-open:inline">Masquer la carte</span>
        </summary>
        <iframe
          src={info.googleMapsEmbedUrl}
          title={`Carte : ${info.address}`}
          loading="lazy"
          referrerPolicy="no-referrer-when-downgrade"
          className="aspect-[4/3] w-full border-0 sm:aspect-[16/7]"
        />
      </details>
    </Section>
  );
}
