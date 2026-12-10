import Link from "next/link";

import { archetypeStyle } from "@/lib/archetypes";
import { env } from "@/lib/env";
import { reactivationLink } from "@/lib/hibernation";
import { resolveLayout } from "@/lib/layout";
import type { PublicSite } from "@/lib/site";
import { themeStyle } from "@/lib/theme";

import { phoneOf } from "./v2/common";

/**
 * Encart « Site en pause » d'un essai en veille. Sobre : couleurs et polices du site (archétype ou thème v1),
 * aucun effet. Reste utilisable : téléphone (tel:) et adresse du commerce, seulement s'ils existent.
 * Le badge « Propulsé par … » reste visible. Bouton « Réactiver mon site » : seulement si FOUNDER_WHATSAPP est valide.
 */
export function HibernationNotice({ site, showBadge }: { site: PublicSite; showBadge: boolean }) {
  const { BRAND_NAME, MARKETING_DOMAIN, FOUNDER_WHATSAPP } = env();

  const layout = resolveLayout(site.config);
  const v2 = layout.kind === "v2";
  const phone = phoneOf(site.config.hero.ctaLink, site.config.legal.contact);
  const address = site.config.practicalInfo.address.trim();

  const card = v2
    ? "arch rounded-a-lg border border-line bg-surface text-ink"
    : "rounded-2xl border border-black/10 bg-white text-neutral-900";
  const muted = v2 ? "text-muted" : "text-neutral-600";
  const link = v2 ? "underline underline-offset-4" : "underline underline-offset-4";
  const button = v2 ? "rounded-a-button" : "rounded-full";
  const style = v2 ? archetypeStyle(layout.archetype, layout.accent) : themeStyle(site.config.theme);

  return (
    <section
      aria-labelledby="veille-titre"
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/20 p-4"
    >
      <div style={style} className={`w-full max-w-md space-y-5 p-6 shadow-xl sm:p-8 ${card}`}>
        <h1 id="veille-titre" className={v2 ? "a-heading text-3xl" : "font-heading text-3xl font-bold"}>
          Site en pause
        </h1>
        <p className={muted}>Ce site est momentanément indisponible. Vous pouvez contacter directement {site.name}.</p>

        {(phone || address) && (
          <ul className="space-y-2">
            {phone && (
              <li>
                <a href={phone.href} className={`${link} font-semibold`}>
                  Appeler {phone.label}
                </a>
              </li>
            )}
            {address && <li className={muted}>{address}</li>}
          </ul>
        )}

        {FOUNDER_WHATSAPP && (
          <div className={`border-t pt-5 ${v2 ? "border-line" : "border-black/10"}`}>
            <p className={`mb-3 text-sm ${muted}`}>Vous êtes le propriétaire de ce site ?</p>
            <a
              href={reactivationLink(FOUNDER_WHATSAPP, site.name)}
              className={`inline-flex h-12 items-center justify-center bg-brand px-5 text-base font-semibold text-brand-contrast hover:opacity-90 ${button}`}
            >
              Réactiver mon site
            </a>
          </div>
        )}

        <p className="text-sm">
          <Link href="/mentions-legales" className={`${link} ${muted}`}>
            Mentions légales
          </Link>
        </p>

        {showBadge && (
          <p>
            <a
              href={`https://${MARKETING_DOMAIN}`}
              className={`inline-block rounded-full border px-3 py-1 text-xs ${muted} ${v2 ? "border-line" : "border-black/10"}`}
            >
              Propulsé par {BRAND_NAME}
            </a>
          </p>
        )}
      </div>
    </section>
  );
}
