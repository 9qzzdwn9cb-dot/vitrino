import Link from "next/link";
import type { ReactNode } from "react";

import { env } from "@/lib/env";

import { ContactForm } from "./root/contact-form";
import { RootFooter, RootHeader, RootPage } from "./root/chrome";

/**
 * Captures du site d'exemple `/exemples/coiffure` en mobile (390 px, sans bandeau « Exemple fictif ») :
 * `apercu-coiffure.webp` (haut de page) et `apercu-coiffure-bas.webp` (page défilée de 760 px : le bouton Appeler fixé
 * en bas apparaît une fois les boutons du haut sortis de l'écran). À refaire si l'exemple change.
 */
const CAPTURE_HAUT = { src: "/exemples/apercu-coiffure.webp", width: 780, height: 1624 };
const CAPTURE_BAS = { src: "/exemples/apercu-coiffure-bas.webp", width: 780, height: 1624 };

const ROW = "grid grid-cols-1 items-start gap-8 min-[900px]:grid-cols-[minmax(0,1fr)_280px] min-[900px]:gap-16";
const SECTION = "py-10 sm:py-14";
/** Bande pleine largeur, fond pâle : déborde du conteneur sans créer de défilement horizontal. */
const BAND = "bg-pale shadow-[0_0_0_100vmax_var(--color-pale)] [clip-path:inset(0_-100vmax)]";
const BAND_SECTION = `${BAND} py-10 sm:py-14`;
const H2 = "mb-3.5 font-titre text-[28px] leading-[1.15] font-bold tracking-[-0.015em] text-enseigne sm:text-[30px]";
const P = "mb-[18px] max-w-[62ch]";
const NOTE = "text-sm leading-normal text-doux";
const LINK = "text-enseigne underline underline-offset-[3px]";
const CTA =
  "inline-block rounded-[4px] bg-etiquette px-6 py-[17px] text-[17px] leading-none font-semibold text-enseigne no-underline hover:bg-[#e8b71e]";

/** Un téléphone qui montre une capture du site d'exemple. */
function Phone({ capture, alt, caption, eager = false }: { capture: typeof CAPTURE_HAUT; alt: string; caption: ReactNode; eager?: boolean }) {
  return (
    <figure className="m-0 justify-self-center min-[900px]:justify-self-end">
      <div className="h-[520px] w-[260px] overflow-hidden rounded-[38px] border-[10px] border-enseigne bg-white shadow-[0_24px_48px_-24px_rgba(23,36,58,0.45)]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={capture.src}
          width={capture.width}
          height={capture.height}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          alt={alt}
          className="block w-full"
        />
      </div>
      <figcaption className={`${NOTE} mt-3 max-w-[260px]`}>{caption}</figcaption>
    </figure>
  );
}

function Section({ id, title, children, piece, band = false }: { id: string; title: string; children: ReactNode; piece?: ReactNode; band?: boolean }) {
  const heading = (
    <h2 id={id} className={H2}>
      {title}
    </h2>
  );
  return (
    <section aria-labelledby={id} className={band ? BAND_SECTION : SECTION}>
      {piece ? (
        <div className={ROW}>
          <div>
            {heading}
            {children}
          </div>
          {piece}
        </div>
      ) : (
        <>
          {heading}
          {children}
        </>
      )}
    </section>
  );
}

const BENEFITS: ReadonlyArray<readonly [string, string]> = [
  ["On voit tout de suite si vous êtes ouvert.", "Vos horaires du jour sont en haut de la page, avec l'adresse et l'itinéraire."],
  [
    "On vous appelle d'un geste.",
    "Un bouton pour vous appeler en haut de la page, puis fixé en bas de l'écran dès qu'on descend.",
  ],
  ["Rien n'est inventé.", "Un prix ou un avis n'apparaît que s'il figure déjà sur votre fiche ou votre site."],
  ["Un changement ? Un message suffit.", "Congés, nouvelle prestation, horaires d'été : vous m'écrivez, je m'en occupe, selon votre formule (voir plus bas)."],
];

const STEPS: ReadonlyArray<readonly [string, string]> = [
  ["Vous recevez un lien.", "Votre site est déjà en ligne, à une adresse provisoire. Vous l'ouvrez sur votre téléphone."],
  ["Vous regardez.", "Si ça ne vous intéresse pas, vous ne répondez pas, ou vous répondez STOP."],
  ["Vous essayez 7 jours, gratuitement.", "Vous me dites ce qu'il faudrait changer, on en parle."],
  ["Vous le gardez, ou pas.", "Sans engagement, résiliable chaque mois. Votre nom de domaine reste à votre nom."],
];

const FAQ: ReadonlyArray<readonly [string, string]> = [
  ["Je peux arrêter quand je veux ?", "Oui, chaque mois, sans frais et sans justification."],
  ["Mon nom de domaine m'appartient ?", "Oui. Il est à votre nom et vous le payez directement. Je m'occupe seulement de le brancher."],
  [
    "Que devient mon site si j'arrête ?",
    "Il est mis hors ligne, et ses données sont supprimées 30 jours plus tard. Vous pouvez me demander une copie avant.",
  ],
  ["Je n'ai pas de site du tout. C'est possible ?", "Oui. Le plus souvent, votre fiche Google suffit pour préparer une première version."],
];

const PRICE_ROWS: ReadonlyArray<{ label: string; essentiel: string; premium: string }> = [
  { label: "Site, hébergement, mentions légales", essentiel: "Oui", premium: "Oui" },
  { label: "Branchement de votre nom de domaine", essentiel: "Oui", premium: "Oui" },
  { label: "Modifications", essentiel: "1 par mois, sous 72 h, par SMS ou e-mail", premium: "À la demande, aussi par WhatsApp" },
  { label: "Formulaire de demande de devis", essentiel: "Non", premium: "Oui" },
  { label: "Bandeau d'information (congés, actualité)", essentiel: "Non", premium: "Oui" },
];

/** Page d'accueil de l'agence, servie sur le domaine racine : une lettre. Server Component : aucun JavaScript côté visiteur, aucun cookie. */
export function RootLanding() {
  const { BRAND_NAME, PREVIEW_BASE_DOMAIN, FOUNDER_FIRST_NAME: prenom } = env();
  const badge = `Petite mention « Propulsé par ${BRAND_NAME} »`;

  return (
    <RootPage>
      <RootHeader contactHref="#ecrire" />
      <main id="contenu" tabIndex={-1} className="mx-auto w-full max-w-[1080px] flex-1 px-6 focus:outline-none">
        {/* Ouverture : la lettre commence, à côté de ce que le commerçant reçoit */}
        <section aria-labelledby="titre-lettre" className={`${BAND} pt-10 pb-12 sm:pt-12 sm:pb-14`}>
          <div className={ROW}>
            <div>
              <h1
                id="titre-lettre"
                className="mb-6 max-w-[14ch] font-titre text-[clamp(40px,6.4vw,72px)] leading-[1.02] font-bold tracking-[-0.025em] text-enseigne"
              >
                Votre site est prêt avant qu&apos;on se parle.
              </h1>
              <p className={`${P} text-[21px] text-enseigne`}>
                {prenom ? `Bonjour, je m'appelle ${prenom}. Je fais` : "Bonjour. Je fais"} des sites pour les commerces de quartier&nbsp;:
                boulangeries, salons de coiffure, artisans, restaurants.
              </p>
              <p className={P}>
                Vous ne remplissez pas de questionnaire. Je prépare une première version de votre site à partir de ce que vos clients voient
                déjà, je la relis moi-même, et je vous envoie le lien. Vous la regardez sur votre téléphone, et vous décidez.
              </p>
              <p className="mb-0">
                <a href="#ecrire" className={CTA}>
                  Demander ma démo
                </a>
              </p>
            </div>
            <Phone
              capture={CAPTURE_HAUT}
              eager
              alt="Le site d'exemple du Salon Mirabelle sur un téléphone : le nom du salon, l'ouverture du jour, le bouton pour appeler et la liste des prestations."
              caption={
                <>
                  Ce que vous ouvrez en touchant le lien. Ici, un salon inventé&nbsp;:{" "}
                  <span className="break-all text-enseigne">salon-mirabelle.{PREVIEW_BASE_DOMAIN}</span>
                </>
              }
            />
          </div>
        </section>

        {/* Ce que le site change pour le commerçant */}
        <Section
          id="titre-change"
          title="Ce que ça change pour vous"
          piece={
            <Phone
              capture={CAPTURE_BAS}
              alt="Le même site, plus bas dans la page : les prestations, les horaires de la semaine, et le bouton Appeler fixé en bas de l'écran."
              caption="Plus bas dans la page, le bouton Appeler reste à portée de pouce."
            />
          }
        >
          <ul className="m-0 mt-2 grid list-none gap-x-8 p-0 sm:grid-cols-2">
            {BENEFITS.map(([lead, rest]) => (
              <li key={lead} className="py-4 before:mb-3 before:block before:h-1 before:w-8 before:rounded-full before:bg-etiquette">
                <strong className="block text-enseigne">{lead}</strong>
                {rest}
              </li>
            ))}
          </ul>
          <p className={`${NOTE} mt-4 max-w-[62ch]`}>
            Les deux sites d&apos;exemple sont des commerces inventés, pour ne montrer personne sans son accord&nbsp;:{" "}
            <Link href="/exemples/coiffure" className={LINK}>
              Salon Mirabelle
            </Link>{" "}
            et{" "}
            <Link href="/exemples/boulangerie" className={LINK}>
              Boulangerie du Pré
            </Link>
            .
          </p>
        </Section>

        {/* Le parcours, vu du commerçant */}
        <Section id="titre-ordre" title="Comment ça se passe pour vous" band>
          <ol className="m-0 mt-2 grid list-none gap-x-8 p-0 [counter-reset:s] sm:grid-cols-2 lg:grid-cols-4">
            {STEPS.map(([lead, rest]) => (
              <li
                key={lead}
                className="py-4 [counter-increment:s] before:mb-3 before:flex before:size-11 before:items-center before:justify-center before:rounded-full before:bg-etiquette before:font-titre before:text-[22px] before:leading-none before:font-bold before:text-enseigne before:content-[counter(s)]"
              >
                <strong className="block text-enseigne">{lead}</strong>
                {rest}
              </li>
            ))}
          </ol>
        </Section>

        {/* Prix : un tableau simple (listes empilées sur mobile) */}
        <Section id="titre-prix" title="Ce que ça coûte">
          <p className={P}>Deux formules, sans frais de mise en service. L&apos;essai de 7 jours est gratuit dans les deux cas.</p>

          <div className="mt-2.5 mb-3.5 sm:hidden">
            {(
              [
                ["Essentiel", "49 € par mois", "essentiel"],
                ["Premium", "89 € par mois", "premium"],
              ] as const
            ).map(([name, price, key]) => (
              <div key={key} className="mb-6">
                <h3 className="font-titre text-xl leading-tight font-bold text-enseigne">{name}</h3>
                <p className="mb-1 text-[15px] leading-snug text-doux">{price}</p>
                <dl className="m-0 text-base">
                  {PRICE_ROWS.map((row) => (
                    <div key={row.label} className="border-t border-filet py-3">
                      <dt>{row.label}</dt>
                      <dd className="m-0 text-enseigne">{row[key]}</dd>
                    </div>
                  ))}
                  <div className="border-t border-filet py-3">
                    <dt>{badge}</dt>
                    <dd className="m-0 text-enseigne">{key === "essentiel" ? "Oui" : "Non"}</dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>

          <table className="mt-2.5 mb-3.5 hidden w-full border-collapse text-base sm:table">
            <caption className="sr-only">Comparaison des formules Essentiel et Premium</caption>
            <thead>
              <tr>
                <td className="pr-3 pb-1" />
                <th scope="col" className="pr-3 pb-1 text-left align-top font-titre text-xl leading-tight font-bold text-enseigne">
                  Essentiel
                  <span className="block font-corps text-[15px] leading-snug font-normal text-doux">49 € par mois</span>
                </th>
                <th scope="col" className="pr-3 pb-1 text-left align-top font-titre text-xl leading-tight font-bold text-enseigne">
                  Premium
                  <span className="block font-corps text-[15px] leading-snug font-normal text-doux">89 € par mois</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {[...PRICE_ROWS, { label: badge, essentiel: "Oui", premium: "Non" }].map((row) => (
                <tr key={row.label}>
                  <th scope="row" className="w-[40%] border-t border-filet py-3 pr-3 text-left align-top font-normal">
                    {row.label}
                  </th>
                  <td className="border-t border-filet py-3 pr-3 align-top text-enseigne">{row.essentiel}</td>
                  <td className="border-t border-filet py-3 pr-3 align-top text-enseigne">{row.premium}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className={`${NOTE} mb-0`}>TVA non applicable, art. 293 B du CGI.</p>
        </Section>

        {/* Questions */}
        <Section id="titre-questions" title="Ce qu'on me demande souvent" band>
          <dl className="m-0 grid gap-x-8 sm:grid-cols-2">
            {FAQ.map(([q, a]) => (
              <div key={q} className="border-t border-filet py-4">
                <dt className="font-semibold text-enseigne">{q}</dt>
                <dd className="m-0 mt-1">{a}</dd>
              </div>
            ))}
          </dl>
        </Section>

        {/* Contact : la lettre se termine */}
        <section id="ecrire" aria-labelledby="titre-ecrire" className={`${SECTION} scroll-mt-4`}>
          <h2 id="titre-ecrire" className={H2}>
            M&apos;écrire
          </h2>
          <div className="grid grid-cols-1 items-start gap-8 min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] min-[900px]:gap-16">
            <div>
              <p className={P}>
                Pour demander votre démo, poser une question, ou me dire que votre commerce n&apos;a pas encore de site.
              </p>
              <h3 className="mb-2 font-semibold text-enseigne">Ce qui se passe ensuite</h3>
              <p className={`${P} mb-0`}>
                Je lis votre message moi-même et je vous réponds, par téléphone ou par e-mail selon ce que vous m&apos;avez laissé. Si vous
                demandez une démo, je prépare votre site à partir de votre fiche Google si elle est assez complète, et je vous envoie le lien.
              </p>
            </div>
            <div>
              <ContactForm />
              {prenom ? <p className="mt-1.5 mb-0 font-signature text-[30px] leading-none text-enseigne italic">{prenom}</p> : null}
            </div>
          </div>
        </section>
      </main>
      <RootFooter />
    </RootPage>
  );
}
