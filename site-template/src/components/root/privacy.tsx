import Link from "next/link";

import { env } from "@/lib/env";

import { RootFooter, RootHeader, RootPage } from "./chrome";

/*
 * À relire (double relecture juridique, CLAUDE.md §8) : politique de confidentialité du site de l'agence
 * (domaine racine), limitée au formulaire de contact. Aucun texte n'a été validé par un juriste.
 * Valeurs d'identité absentes : « à renseigner », jamais inventées.
 */
const UPDATED_AT = "10 décembre 2026";
const TO_FILL = "à renseigner";

function formatSiret(siret: string): string {
  return `${siret.slice(0, 3)} ${siret.slice(3, 6)} ${siret.slice(6, 9)} ${siret.slice(9)}`;
}

function Contact({ value }: { value: string }) {
  const href = value.startsWith("+") ? `tel:${value}` : `mailto:${value}`;
  return (
    <a href={href} className="underline underline-offset-4">
      {value}
    </a>
  );
}

/** Politique de confidentialité du domaine racine : formulaire de contact, sans cookie ni mesure d'audience. */
export function RootPrivacy() {
  const { BRAND_NAME, BRAND_LEGAL_NAME, BRAND_SIRET, BRAND_CONTACT } = env();
  const contact = BRAND_CONTACT ? <Contact value={BRAND_CONTACT} /> : TO_FILL;
  const link = "underline underline-offset-4";

  return (
    <RootPage>
      <RootHeader />
      <main id="contenu" tabIndex={-1} className="flex-1 focus:outline-none">
        <article className="mx-auto max-w-3xl space-y-8 px-5 py-12 text-lg leading-relaxed text-doux sm:px-8 [&_h2]:mb-2 [&_h2]:font-titre [&_h2]:text-2xl [&_h2]:font-bold [&_h2]:text-texte">
          <h1 className="font-titre text-4xl font-extrabold tracking-tight text-enseigne">Politique de confidentialité</h1>
          <p className="text-base">Dernière mise à jour : {UPDATED_AT}</p>

          <section>
            <h2>Qui est responsable de vos données ?</h2>
            <p>
              Responsable du traitement : {BRAND_LEGAL_NAME ?? TO_FILL}, nom commercial {BRAND_NAME}
              <br />
              SIRET : {BRAND_SIRET ? formatSiret(BRAND_SIRET) : TO_FILL}
              <br />
              Contact : {contact}
            </p>
          </section>

          <section>
            <h2>Formulaire de contact</h2>
            <ul className="list-disc space-y-1 pl-6">
              <li>
                Données : celles que vous saisissez dans le formulaire : votre nom, le nom de votre commerce (facultatif), votre
                téléphone et/ou votre e-mail, votre message.
              </li>
              <li>Finalité : répondre à votre demande.</li>
              <li>
                Base légale : mesures précontractuelles prises à votre demande lorsque vous demandez une démo ou une offre, et
                intérêt légitime à répondre à votre demande.
              </li>
              <li>Durée de conservation : 12 mois, puis suppression.</li>
              <li>
                Destinataires : {BRAND_NAME} seul, et ses sous-traitants techniques : l&apos;hébergeur du site (Hetzner, Allemagne),
                Cloudflare (acheminement sécurisé des pages) et l&apos;hébergeur de la base de données (Supabase, serveurs situés dans
                l&apos;Union européenne). Vos données ne sont ni vendues ni cédées.
                {/* À TRANCHER (fondateur + relecture juridique) : consultation des messages depuis l'étranger (hors UE) et garanties associées. */}
              </li>
              <li>Le nom et le message sont nécessaires, ainsi qu&apos;au moins un moyen de vous répondre : sans eux, nous ne pouvons pas traiter votre demande.</li>
            </ul>
          </section>

          <section>
            <h2>Cookies et mesure d&apos;audience</h2>
            <p>
              Ce site ne dépose aucun cookie et ne mesure pas son audience. Comme pour tout site, l&apos;hébergeur et Cloudflare voient
              techniquement l&apos;adresse IP le temps de la connexion et peuvent la garder brièvement dans leurs journaux de sécurité ;
              {" "}{BRAND_NAME} ne l&apos;utilise pas et ne l&apos;enregistre pas.
            </p>
          </section>

          <section>
            <h2>Vos droits</h2>
            <p>
              Vous disposez des droits d&apos;accès, de rectification, d&apos;effacement, d&apos;opposition et de limitation. Écrivez à {contact}.
              Vous pouvez aussi introduire une réclamation auprès de la CNIL (
              <a href="https://www.cnil.fr/fr/plaintes" className={link}>
                cnil.fr
              </a>
              ).
            </p>
          </section>

          <p>
            <Link href="/" className={`${link} inline-flex min-h-11 items-center font-semibold text-enseigne`}>
              Retour à l&apos;accueil
            </Link>
          </p>
        </article>
      </main>
      <RootFooter />
    </RootPage>
  );
}
