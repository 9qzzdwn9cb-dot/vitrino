import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { SiteShell } from "@/components/site/site-shell";
import { QuoteStamp } from "@/components/site/v2/quote-stamp";
import { env } from "@/lib/env";
import { ROOT_KEY } from "@/lib/host";
import { resolveLayout } from "@/lib/layout";
import { isProspectStatus } from "@/lib/prospect-footer";
import { resolveSite } from "@/lib/resolve";

export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

export const metadata: Metadata = {
  title: "Ne plus être contacté",
  robots: { index: false, follow: false },
};

/**
 * Opposition à la prospection. Volontairement un POST : les aperçus de liens (WhatsApp, iMessage)
 * font des GET et ne doivent jamais déclencher l'opposition. Servie seulement pour une démo de prospect.
 */
export default async function OptOutPage({ params }: PageProps<"/[site]/ne-plus-etre-contacte">) {
  const resolved = await resolveSite((await params).site, "/ne-plus-etre-contacte");
  if (resolved?.kind !== "site" || !isProspectStatus(resolved.site.status)) notFound();

  const { site } = resolved;
  const v2 = resolveLayout(site.config).kind === "v2";
  const { BRAND_NAME, BRAND_CONTACT } = env();
  const link = "underline underline-offset-4";

  return (
    <SiteShell site={site} trackVisits={false} legalPage>
      <div className={v2 ? "mx-auto max-w-3xl space-y-4 px-4 py-12 text-muted" : "mx-auto max-w-3xl space-y-4 px-4 py-12 text-neutral-700"}>
        <h1 className={v2 ? "a-heading text-3xl text-ink" : "font-heading text-3xl font-bold text-neutral-900"}>Ne plus être contacté</h1>
        <p>
          En confirmant, {BRAND_NAME} ne vous contactera plus et cette page de démonstration sera retirée.
        </p>
        <form method="post" action="/api/opposition" className="space-y-3">
          <QuoteStamp />
          <button
            type="submit"
            className="inline-flex h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-brand-contrast focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
          >
            Confirmer
          </button>
        </form>
        <p>
          Vous pouvez aussi répondre STOP au SMS reçu
          {BRAND_CONTACT && (
            <>
              {" "}ou écrire à{" "}
              <a href={BRAND_CONTACT.startsWith("+") ? `tel:${BRAND_CONTACT}` : `mailto:${BRAND_CONTACT}`} className={link}>
                {BRAND_CONTACT}
              </a>
            </>
          )}
          .
        </p>
      </div>
    </SiteShell>
  );
}
