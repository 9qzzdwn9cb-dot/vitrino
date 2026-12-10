import Link from "next/link";

import { QuoteStamp } from "@/components/site/v2/quote-stamp";
import { CONTACT_LIMITS } from "@/lib/contact-form";
import { PHONE_HTML_PATTERN } from "@/lib/quote-form";

const FIELD = "block w-full rounded-[4px] border border-[#8c97a3] bg-white px-3.5 py-3 text-[17px] font-normal text-enseigne";
const LABEL = "grid gap-1.5 text-[15px] font-medium text-enseigne";

/**
 * Formulaire de contact de l'accueil. HTML natif, POST vers /api/contact : fonctionne sans JavaScript.
 * Le champ caché `t` (heure d'affichage) est posé par un tout petit composant client ; sans lui, l'envoi reste possible.
 */
export function ContactForm() {
  return (
    <form method="post" action="/api/contact" className="relative grid max-w-[520px] gap-4">
      <p className="text-sm leading-normal text-doux">Les champs marqués * sont obligatoires.</p>

      <div className={LABEL}>
        <label htmlFor="contact-nom">
          Votre nom<span aria-hidden="true"> *</span>
        </label>
        <input id="contact-nom" name="name" type="text" required maxLength={CONTACT_LIMITS.name} autoComplete="name" className={FIELD} />
      </div>

      <div className={LABEL}>
        <label htmlFor="contact-commerce">
          Votre commerce, si vous voulez
        </label>
        <input id="contact-commerce" name="business" type="text" maxLength={CONTACT_LIMITS.business} autoComplete="organization" className={FIELD} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className={LABEL}>
          <label htmlFor="contact-tel">
            Téléphone
          </label>
          <input
            id="contact-tel"
            name="phone"
            type="tel"
            inputMode="tel"
            pattern={PHONE_HTML_PATTERN}
            maxLength={20}
            autoComplete="tel"
            title="6 à 20 caractères : chiffres, espaces, points, tirets, parenthèses, + au début"
            aria-describedby="contact-aide"
            className={FIELD}
          />
        </div>
        <div className={LABEL}>
          <label htmlFor="contact-email">
            E-mail
          </label>
          <input
            id="contact-email"
            name="email"
            type="email"
            maxLength={CONTACT_LIMITS.email}
            autoComplete="email"
            aria-describedby="contact-aide"
            className={FIELD}
          />
        </div>
      </div>
      <p id="contact-aide" className="-mt-2 text-sm leading-normal text-doux">
        Un téléphone ou un e-mail suffit.
      </p>

      <div className={LABEL}>
        <label htmlFor="contact-message">
          Votre message<span aria-hidden="true"> *</span>
        </label>
        <textarea
          id="contact-message"
          name="message"
          required
          rows={5}
          minLength={CONTACT_LIMITS.messageMin}
          maxLength={CONTACT_LIMITS.messageMax}
          aria-describedby="contact-message-aide"
          className={FIELD}
        />
        <p id="contact-message-aide" className="text-sm leading-normal font-normal text-doux">
          Entre {CONTACT_LIMITS.messageMin} et {CONTACT_LIMITS.messageMax} caractères.
        </p>
      </div>

      {/* Champ piège : hors écran, invisible pour les humains et les lecteurs d'écran. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label>
          Ne pas remplir
          <input type="text" name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
        </label>
      </div>
      <QuoteStamp />

      <button
        type="submit"
        className="inline-flex cursor-pointer items-center justify-self-start rounded-[4px] bg-etiquette px-6 py-[17px] text-[17px] leading-none font-semibold text-enseigne hover:bg-[#e8b71e]"
      >
        Envoyer mon message
      </button>

      <p className="text-sm leading-normal text-doux">
        Vos coordonnées servent seulement à vous répondre et sont supprimées au bout de 12 mois.{" "}
        <Link href="/confidentialite" className="underline underline-offset-4">
          Confidentialité
        </Link>
      </p>
    </form>
  );
}
