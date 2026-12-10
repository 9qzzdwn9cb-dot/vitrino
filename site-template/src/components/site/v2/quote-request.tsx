import Link from "next/link";

import type { QuoteState } from "@/lib/site";
import { PHONE_HTML_PATTERN, QUOTE_LIMITS } from "@/lib/quote-form";

import { Section, SectionTitle } from "./common";
import { QuoteStamp } from "./quote-stamp";

const FIELD =
  "mt-1 block w-full rounded-a-lg border border-line bg-page px-3 py-2.5 text-base text-ink placeholder:text-muted/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-60";

/**
 * Demande de devis (v2). Formulaire HTML natif, envoyé en POST vers /api/devis : fonctionne sans JavaScript.
 * En mode « preview » (démo), tout est désactivé et rien ne peut être envoyé.
 */
export function QuoteRequestSection({
  services,
  state,
  businessName,
  brandName,
}: {
  services: string[];
  state: Exclude<QuoteState, "hidden">;
  businessName: string;
  brandName: string;
}) {
  const preview = state === "preview";

  return (
    <Section id="devis">
      <SectionTitle>Demander un devis</SectionTitle>
      <p className="mt-3 max-w-2xl text-pretty text-muted">
        Décrivez votre besoin : {businessName} vous répond directement. Indiquez un téléphone ou un e-mail (un seul suffit).
      </p>
      <p className="mt-2 text-sm text-muted">
        Les champs marqués * sont obligatoires : sans eux, {businessName} ne peut pas répondre à votre demande.
      </p>

      <form method="post" action="/api/devis" className="relative mt-8 max-w-2xl space-y-5" aria-describedby={preview ? "devis-apercu" : undefined}>
        <fieldset disabled={preview} className="min-w-0 space-y-5 border-0 p-0">
          <legend className="sr-only">Votre demande de devis</legend>

          <div>
            <label htmlFor="devis-nom" className="font-semibold">
              Nom<span aria-hidden="true"> *</span>
            </label>
            <input id="devis-nom" name="name" type="text" required maxLength={QUOTE_LIMITS.name} autoComplete="name" className={FIELD} />
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label htmlFor="devis-tel" className="font-semibold">
                Téléphone<span aria-hidden="true"> *</span>
              </label>
              <input
                id="devis-tel"
                name="phone"
                type="tel"
                inputMode="tel"
                pattern={PHONE_HTML_PATTERN}
                maxLength={20}
                autoComplete="tel"
                title="6 à 20 caractères : chiffres, espaces, points, tirets, parenthèses, + au début"
                aria-describedby="devis-contact-aide"
                className={FIELD}
              />
            </div>
            <div>
              <label htmlFor="devis-email" className="font-semibold">
                E-mail<span aria-hidden="true"> *</span>
              </label>
              <input
                id="devis-email"
                name="email"
                type="email"
                maxLength={QUOTE_LIMITS.email}
                autoComplete="email"
                aria-describedby="devis-contact-aide"
                className={FIELD}
              />
            </div>
          </div>
          <p id="devis-contact-aide" className="-mt-2 text-sm text-muted">
            Renseignez au moins un des deux : téléphone ou e-mail.
          </p>

          {services.length > 0 && (
            <div>
              <label htmlFor="devis-prestation" className="font-semibold">
                Prestation
              </label>
              <select id="devis-prestation" name="service" defaultValue="" className={FIELD}>
                <option value="">Autre / je ne sais pas</option>
                {services.map((service) => (
                  <option key={service} value={service}>
                    {service}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="devis-message" className="font-semibold">
              Votre message<span aria-hidden="true"> *</span>
            </label>
            <textarea
              id="devis-message"
              name="message"
              required
              rows={5}
              minLength={QUOTE_LIMITS.messageMin}
              maxLength={QUOTE_LIMITS.messageMax}
              aria-describedby="devis-message-aide"
              className={FIELD}
            />
            <p id="devis-message-aide" className="mt-1 text-sm text-muted">
              Entre {QUOTE_LIMITS.messageMin} et {QUOTE_LIMITS.messageMax} caractères.
            </p>
          </div>

          {/* Champ piège : hors écran, invisible pour les humains et les lecteurs d'écran. */}
          <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
            <label>
              Ne pas remplir
              <input type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
            </label>
          </div>
          {!preview && <QuoteStamp />}

          <button
            type="submit"
            className="inline-flex h-12 items-center justify-center rounded-a-button bg-brand px-6 font-semibold text-brand-contrast transition motion-reduce:transition-none hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50"
          >
            Envoyer ma demande
          </button>
        </fieldset>

        <p className="text-sm text-muted">
          {businessName} traite ces données pour répondre à votre demande de devis ; elles transitent par {brandName}, qui héberge ce
          site, et sont conservées 12 mois. Vos droits et le détail :{" "}
          {preview ? (
            "voir les mentions légales du site"
          ) : (
            <Link href="/mentions-legales#donnees" className="underline underline-offset-4">
              mentions légales
            </Link>
          )}
          .
        </p>
        {preview && (
          <p id="devis-apercu" role="status" className="rounded-a-lg border border-line bg-surface px-4 py-3 text-sm text-muted">
            Formulaire activé avec l&apos;abonnement : les demandes arriveront directement chez le commerçant.
          </p>
        )}
      </form>
    </Section>
  );
}
