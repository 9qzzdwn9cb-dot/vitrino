import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { RootFooter, RootHeader, RootPage } from "@/components/root/chrome";
import { SiteShell } from "@/components/site/site-shell";
import { env } from "@/lib/env";
import { ROOT_KEY } from "@/lib/host";
import { resolveLayout } from "@/lib/layout";
import { resolveSite, siteRobots } from "@/lib/resolve";

export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

/** Valeur absente : jamais d'information inventée. */
const TO_FILL = "à renseigner";

/** 12345678901234 -> 123 456 789 01234 */
function formatSiret(siret: string): string {
  return `${siret.slice(0, 3)} ${siret.slice(3, 6)} ${siret.slice(6, 9)} ${siret.slice(9)}`;
}

/** +33465711234 -> 04 65 71 12 34 (numéros français) ; autres formats inchangés. */
function formatPhone(e164: string): string {
  const fr = /^\+33([1-9])(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(e164);
  return fr ? `0${fr.slice(1).join(" ")}` : e164;
}

function Contact({ value }: { value: string }) {
  if (value.startsWith("+")) {
    return <a href={`tel:${value}`} className="underline underline-offset-4">{formatPhone(value)}</a>;
  }
  return <a href={`mailto:${value}`} className="underline underline-offset-4">{value}</a>;
}

/** Téléphone saisi librement (« 06 12 34 56 78 » ou « +33612345678 ») : lien tel: sur les chiffres. */
function Phone({ value }: { value: string }) {
  const dial = value.replace(/[^\d+]/g, "");
  return <a href={`tel:${dial}`} className="underline underline-offset-4">{value.startsWith("+") ? formatPhone(dial) : value}</a>;
}

/** Identité de l'entreprise individuelle (LCEN art. 1-1 : nom, domicile, téléphone, immatriculation). */
function BrandIdentity() {
  const { BRAND_NAME, BRAND_LEGAL_NAME, BRAND_SIRET, BRAND_ADDRESS, BRAND_PHONE, BRAND_CONTACT } = env();
  return (
    <p>
      {BRAND_LEGAL_NAME ?? TO_FILL}, entreprise individuelle (EI), nom commercial {BRAND_NAME}
      <br />
      Immatriculation au Registre national des entreprises (RNE), SIRET : {BRAND_SIRET ? formatSiret(BRAND_SIRET) : TO_FILL}
      <br />
      Adresse : {BRAND_ADDRESS ?? TO_FILL}
      <br />
      Téléphone : {BRAND_PHONE ? <Phone value={BRAND_PHONE} /> : TO_FILL}
      {BRAND_CONTACT && BRAND_CONTACT !== BRAND_PHONE && (
        <>
          <br />
          Contact : <Contact value={BRAND_CONTACT} />
        </>
      )}
    </p>
  );
}

function HostingIdentity() {
  const { HOSTING_NAME, HOSTING_ADDRESS, HOSTING_PHONE, HOSTING_URL } = env();
  return (
    <p>
      {HOSTING_NAME ?? TO_FILL}
      <br />
      {HOSTING_ADDRESS ?? TO_FILL}
      <br />
      Téléphone : {HOSTING_PHONE ?? TO_FILL}
      {HOSTING_URL && (
        <>
          <br />
          <a href={HOSTING_URL} className="underline underline-offset-4">
            {HOSTING_URL.replace(/^https:\/\//, "")}
          </a>
        </>
      )}
    </p>
  );
}

/** Mentions légales du site de l'agence (domaine racine) : l'éditeur est l'entreprise elle-même. */
function RootLegal() {
  const { BRAND_NAME, BRAND_LEGAL_NAME } = env();
  return (
    <RootPage>
    <RootHeader />
    <main id="contenu" tabIndex={-1} className="flex-1 focus:outline-none">
    <article className="mx-auto max-w-3xl space-y-8 px-5 py-12 text-lg leading-relaxed text-doux sm:px-8 [&_h2]:mb-2 [&_h2]:font-titre [&_h2]:text-2xl [&_h2]:font-bold [&_h2]:text-texte">
      <h1 className="font-titre text-4xl font-extrabold tracking-tight text-enseigne">Mentions légales</h1>
      <section>
        <h2>Éditeur du site</h2>
        <BrandIdentity />
        <p className="mt-2">Directeur de la publication : {BRAND_LEGAL_NAME ?? TO_FILL}</p>
      </section>
      <section>
        <h2>Hébergement</h2>
        <HostingIdentity />
      </section>
      <section>
        <h2>Données personnelles et cookies</h2>
        <p>
          Ce site ne dépose aucun cookie de mesure d&apos;audience ni de publicité. {BRAND_NAME} ne collecte ici que les données que
          vous saisissez dans le formulaire de contact, traitées comme indiqué dans la{" "}
          <Link href="/confidentialite" className="underline underline-offset-4">
            politique de confidentialité
          </Link>
          .
        </p>
      </section>
      <p>
        <Link href="/" className="underline underline-offset-4">
          Retour à l&apos;accueil
        </Link>
      </p>
    </article>
    </main>
    <RootFooter />
    </RootPage>
  );
}

export async function generateMetadata({ params }: PageProps<"/[site]/mentions-legales">): Promise<Metadata> {
  const siteKey = (await params).site;
  const resolved = await resolveSite(siteKey, "/mentions-legales");
  if (resolved?.kind === "root") return { title: `Mentions légales — ${env().BRAND_NAME}` };
  if (resolved?.kind !== "site") return {};
  return { title: `Mentions légales — ${resolved.site.name}`, robots: siteRobots(resolved.site, siteKey) };
}

export default async function LegalPage({ params }: PageProps<"/[site]/mentions-legales">) {
  const resolved = await resolveSite((await params).site, "/mentions-legales");
  if (resolved?.kind === "root") return <RootLegal />;
  if (resolved?.kind !== "site") notFound();

  const { site } = resolved;
  const { legal } = site.config;
  // Mise en page v2 : couleurs de l'archétype (le fond peut être sombre).
  const v2 = resolveLayout(site.config).kind === "v2";
  // Section « données du formulaire de devis » : seulement si le module est présent dans la mise en page.
  const hasQuote = !!site.config.sections?.some((section) => section.type === "quote_request") && site.quoteState === "active";
  const { BRAND_NAME, BRAND_CONTACT } = env();
  const contactPoints = `${site.config.practicalInfo.address} · ${legal.contact.startsWith("+") ? formatPhone(legal.contact) : legal.contact}`;

  return (
    <SiteShell site={site} legalPage>
      <article
        className={
          v2
            ? "mx-auto max-w-3xl space-y-8 px-4 py-12 text-muted [&_h2]:mb-2 [&_h2]:text-xl [&_h2]:text-ink"
            : "mx-auto max-w-3xl space-y-8 px-4 py-12 text-neutral-700 [&_h2]:mb-2 [&_h2]:font-heading [&_h2]:text-xl [&_h2]:font-bold [&_h2]:text-neutral-900"
        }
      >
        <h1 className={v2 ? "a-heading text-3xl text-ink" : "font-heading text-3xl font-bold text-neutral-900"}>
          Mentions légales
        </h1>

        <section>
          <h2 className={v2 ? "a-heading" : undefined}>Éditeur du site</h2>
          <p>
            {legal.companyName}
            <br />
            SIRET : {formatSiret(legal.siret)}
            <br />
            Siège : {legal.address}
            <br />
            Contact : <Contact value={legal.contact} />
            <br />
            Directeur de la publication :{" "}
            {legal.publicationDirector ?? `le représentant légal de ${legal.companyName}`}
          </p>
        </section>

        {/* Formulation à confirmer par double relecture avant les premiers clients (CLAUDE.md §8). */}
        <section>
          <h2 className={v2 ? "a-heading" : undefined}>Conception et hébergement du site</h2>
          <BrandIdentity />
        </section>

        <section>
          <h2 className={v2 ? "a-heading" : undefined}>Infrastructure d&apos;hébergement</h2>
          <HostingIdentity />
        </section>

        <section>
          <h2 className={v2 ? "a-heading" : undefined}>Données personnelles et cookies</h2>
          <p>
            Ce site ne dépose aucun cookie de mesure d&apos;audience ni de publicité. La carte Google Maps
            n&apos;est chargée que si vous cliquez sur « Afficher la carte » ; elle est alors soumise à la
            politique de confidentialité de Google. Ce site compte les visites et les clics (appel, itinéraire,
            réservation, contact) de façon anonyme et agrégée, sans cookie ni identifiant.
          </p>
        </section>

        {hasQuote && (
          <section id="donnees">
            <h2 className={v2 ? "a-heading" : undefined}>Données du formulaire de devis</h2>
            <ul className="list-disc space-y-1 pl-6">
              <li>
                Responsable de traitement : {legal.companyName} (SIRET {formatSiret(legal.siret)}).
              </li>
              <li>Sous-traitant : {BRAND_NAME}, qui héberge le site et le formulaire pour le compte du commerce.</li>
              <li>Finalité : répondre à votre demande de devis.</li>
              <li>Base légale : mesures précontractuelles prises à votre demande (article 6.1.b du RGPD).</li>
              <li>
                Données collectées : nom, téléphone et/ou e-mail, prestation choisie, message. Le nom, le message et au moins un moyen de
                contact sont obligatoires : sans eux, la demande ne peut pas être traitée.
              </li>
              <li>
                Destinataires : le commerçant ; {BRAND_NAME}, sous-traitant qui héberge le site et transmet la demande au commerçant ; ses
                prestataires : base de données (Supabase, Irlande), réseau et sécurité (Cloudflare), envoi de la demande au commerçant par
                e-mail (Resend), sauvegardes chiffrées (GitHub).
              </li>
              <li>
                Transferts hors Union européenne : Cloudflare (États-Unis), qui achemine le trafic du site, est encadré par le Data Privacy
                Framework et les clauses contractuelles types de la Commission européenne ; GitHub (États-Unis, sauvegardes chiffrées), par le
                Data Privacy Framework. Copie des garanties sur demande
                {BRAND_CONTACT ? (
                  <>
                    {" "}
                    auprès de {BRAND_NAME} (<Contact value={BRAND_CONTACT} />)
                  </>
                ) : (
                  <> auprès du commerçant</>
                )}
                .
              </li>
              <li>Durée de conservation : 12 mois, puis suppression ; les sauvegardes chiffrées sont effacées 14 jours plus tard.</li>
              <li>
                Vos droits : accès, rectification, effacement, limitation et portabilité de vos données. Ils s&apos;exercent auprès du
                commerçant : {contactPoints}.
              </li>
              <li>Aucune décision automatisée n&apos;est prise à partir de votre demande.</li>
              <li>
                Vous pouvez aussi introduire une réclamation auprès de la CNIL (
                <a href="https://www.cnil.fr/fr/plaintes" className="underline underline-offset-4">
                  cnil.fr/fr/plaintes
                </a>
                ).
              </li>
            </ul>
          </section>
        )}
      </article>
    </SiteShell>
  );
}
