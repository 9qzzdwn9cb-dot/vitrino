import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { RootPrivacy } from "@/components/root/privacy";
import { SiteShell } from "@/components/site/site-shell";
import { env } from "@/lib/env";
import { ROOT_KEY } from "@/lib/host";
import { resolveLayout } from "@/lib/layout";
import { prospectFooter } from "@/lib/prospect-footer";
import { resolveSite } from "@/lib/resolve";

/*
 * Politique de confidentialité de la PROSPECTION (brouillon juridique de travail non publié).
 * Double relecture faite le 30/11/2026 (étape 55 : RGPD art. 14, CNIL) ; relecture par un avocat dès que le budget le permet (CLAUDE.md §8).
 */

const UPDATED_AT = "30 novembre 2026";

export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

/** Valeur absente : jamais d'information inventée. */
const TO_FILL = "à renseigner";

function formatSiret(siret: string): string {
  return `${siret.slice(0, 3)} ${siret.slice(3, 6)} ${siret.slice(6, 9)} ${siret.slice(9)}`;
}

function Contact({ value }: { value: string }) {
  const href = value.startsWith("+") ? `tel:${value}` : `mailto:${value}`;
  return <a href={href} className="underline underline-offset-4">{value}</a>;
}

export async function generateMetadata({ params }: PageProps<"/[site]/confidentialite">): Promise<Metadata> {
  const resolved = await resolveSite((await params).site, "/confidentialite");
  if (resolved?.kind === "root") return { title: `Politique de confidentialité — ${env().BRAND_NAME}` };
  return { title: "Politique de confidentialité", robots: { index: false, follow: false } };
}

export default async function PrivacyPage({ params }: PageProps<"/[site]/confidentialite">) {
  const resolved = await resolveSite((await params).site, "/confidentialite");
  if (resolved?.kind === "root") return <RootPrivacy />;
  if (resolved?.kind !== "site" || !prospectFooter(resolved.site.status).privacy) notFound();

  const { site } = resolved;
  const v2 = resolveLayout(site.config).kind === "v2";
  const { BRAND_NAME, BRAND_LEGAL_NAME, BRAND_SIRET, BRAND_CONTACT, HOSTING_NAME } = env();
  const contact = BRAND_CONTACT ? <Contact value={BRAND_CONTACT} /> : TO_FILL;
  const link = "underline underline-offset-4";
  const h2 = v2 ? "a-heading" : undefined;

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
          Politique de confidentialité — {BRAND_NAME}
        </h1>
        <p className="text-sm opacity-75">Dernière mise à jour : {UPDATED_AT}</p>

        <p>
          Responsable de traitement : {BRAND_LEGAL_NAME ?? TO_FILL}
          <br />
          SIRET : {BRAND_SIRET ? formatSiret(BRAND_SIRET) : TO_FILL}
          <br />
          Contact : {contact}
        </p>

        <section>
          <h2 className={h2}>1. Prospection de commerçants</h2>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              Données : nom et adresse du commerce, téléphone, e-mail et site professionnels, catégorie, description, horaires,
              prestations et prix publiés, note, avis (avec le nom affiché de leur auteur) et photos de la fiche Google, numéro
              SIRET et, pour une entreprise individuelle, le nom de l&apos;exploitant.
            </li>
            <li>
              Source : données accessibles au public, issues des fiches Google Maps et de l&apos;API publique Recherche d&apos;Entreprises
              (SIRENE).
            </li>
            <li>
              Finalités : vous proposer, en rapport avec votre activité, un site vitrine ; préparer pour cela une page de démonstration,
              rédigée avec l&apos;aide d&apos;une intelligence artificielle à partir de ces données ; tenir la liste des personnes qui ne
              souhaitent plus être contactées.
            </li>
            <li>
              Base légale : intérêt légitime (article 6.1.f du RGPD). Notre intérêt est de faire connaître notre offre à des
              professionnels, en rapport avec leur activité. Vous pouvez vous y opposer à tout moment, sans frais ni justification.
            </li>
            <li>Aucune décision n&apos;est prise à votre égard de façon entièrement automatisée (article 22 du RGPD).</li>
            <li>
              Opposition à tout moment : répondez STOP au SMS, écrivez à {contact}
              {site.status !== "TRIAL" && (
                <>
                  {" "}ou utilisez le lien{" "}
                  <Link href="/ne-plus-etre-contacte" className={link}>
                    Ne plus être contacté
                  </Link>
                </>
              )}
              .
            </li>
          </ul>
        </section>

        <section>
          <h2 className={h2}>2. Sites de démonstration, essais et demandes de devis</h2>
          <p>
            Le commerçant est responsable des demandes de devis envoyées depuis son site ; {BRAND_NAME} agit comme sous-traitant.
            Les statistiques de visite sont anonymes : {BRAND_NAME} n&apos;enregistre ni cookie, ni adresse IP, ni identifiant de
            visiteur. Comme pour tout site, l&apos;hébergeur et Cloudflare voient techniquement l&apos;adresse IP le temps de la
            connexion et peuvent la garder brièvement dans leurs journaux de sécurité ; elle n&apos;est pas utilisée pour ces
            statistiques.
          </p>
        </section>

        <section>
          <h2 className={h2}>3. Destinataires</h2>
          <p>
            Vos données sont traitées par {BRAND_NAME} et ses prestataires techniques : hébergement{HOSTING_NAME ? ` (${HOSTING_NAME})` : ""},
            base de données (Supabase, Irlande), réseau et sécurité (Cloudflare), collecte des fiches publiques Google Maps (Apify), sauvegardes chiffrées et tâches planifiées (GitHub),
            rédaction assistée par intelligence artificielle (Google Gemini, offre payante : vos données ne servent pas à entraîner ses modèles). Les données ne sont pas vendues.
          </p>
        </section>

        <section>
          <h2 className={h2}>4. Durées de conservation</h2>
          <ul className="list-disc space-y-1 pl-6">
            <li>Prospects : 12 mois sans échange, puis suppression.</li>
            <li>
              Opposition : la démonstration est retirée. Seules les informations nécessaires pour respecter votre opposition (numéro
              d&apos;entreprise, téléphone, fiche Google) sont conservées, uniquement à cette fin, tant que nécessaire et au minimum
              3 ans comme le recommande la CNIL, car vos coordonnées peuvent être collectées de nouveau depuis des sources publiques ;
              le reste est supprimé 12 mois après.
            </li>
            <li>Mention « déjà contacté » : 3 ans.</li>
            <li>Demandes de devis : 12 mois.</li>
            <li>Sauvegardes chiffrées de la base : 14 jours ; une donnée supprimée disparaît donc des sauvegardes au plus tard 14 jours après.</li>
          </ul>
        </section>

        <section>
          <h2 className={h2}>5. Transferts hors Union européenne</h2>
          <p>Certains prestataires peuvent traiter des données hors de l&apos;Union européenne, avec les garanties suivantes :</p>
          <ul className="list-disc space-y-1 pl-6">
            <li>
              Google (Gemini, États-Unis) : adhésion au cadre de protection des données UE–États-Unis (Data Privacy Framework).
            </li>
            <li>
              Cloudflare (États-Unis) : Data Privacy Framework et clauses contractuelles types de la Commission européenne.
            </li>
            <li>GitHub (États-Unis, sauvegardes chiffrées) : Data Privacy Framework.</li>
            <li>
              Apify (établi en République tchèque) : clauses contractuelles types lorsque des données sont traitées hors de
              l&apos;Union européenne.
            </li>
          </ul>
          <p className="mt-2">Une copie de ces garanties peut être obtenue en écrivant à {contact}.</p>
        </section>

        <section>
          <h2 className={h2}>6. Vos droits</h2>
          <p>
            Vous disposez des droits d&apos;accès, de rectification, d&apos;effacement, de limitation, d&apos;opposition et, lorsqu&apos;il s&apos;applique, de portabilité. Écrivez à {contact} :
            nous répondons sous un mois. Vous pouvez aussi introduire une réclamation auprès de la CNIL (
            <a href="https://www.cnil.fr/fr/plaintes" className={link}>
              cnil.fr/fr/plaintes
            </a>
            ).
          </p>
        </section>
      </article>
    </SiteShell>
  );
}
