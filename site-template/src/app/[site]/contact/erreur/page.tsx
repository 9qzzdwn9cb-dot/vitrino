import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { RootMessagePage } from "@/components/root/chrome";
import { CONTACT_LIMITS } from "@/lib/contact-form";
import { env } from "@/lib/env";
import { ROOT_KEY } from "@/lib/host";
import { resolveSite } from "@/lib/resolve";

export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

export const metadata: Metadata = {
  title: "Message non envoyé",
  robots: { index: false, follow: false },
};

/** Retour du formulaire de contact en cas d'erreur : domaine racine uniquement. */
export default async function ContactErrorPage({ params }: PageProps<"/[site]/contact/erreur">) {
  const resolved = await resolveSite((await params).site, "/contact/erreur");
  if (resolved?.kind !== "root") notFound();

  const { BRAND_CONTACT } = env();
  const contactHref = BRAND_CONTACT
    ? BRAND_CONTACT.startsWith("+") ? `tel:${BRAND_CONTACT}` : `mailto:${BRAND_CONTACT}`
    : null;

  return (
    <RootMessagePage title="Votre message n'a pas pu être envoyé">
      <p role="status" className="text-lg">
        Vérifiez les informations saisies, puis réessayez :
      </p>
      <ul className="list-disc space-y-1 pl-6 text-lg">
        <li>votre nom est obligatoire ({CONTACT_LIMITS.name} caractères au plus) ;</li>
        <li>indiquez au moins un téléphone (6 à 20 caractères : chiffres, espaces, points, tirets, parenthèses) ou un e-mail valide ;</li>
        <li>le message doit faire entre {CONTACT_LIMITS.messageMin} et {CONTACT_LIMITS.messageMax} caractères.</li>
      </ul>
      <p className="text-lg">
        Si tout est correct, le nombre de messages reçus aujourd&apos;hui est peut-être atteint (protection contre les
        envois automatiques) : réessayez demain
        {contactHref ? (
          <>
            , ou écrivez directement à{" "}
            <a href={contactHref} className="underline underline-offset-4">{BRAND_CONTACT}</a>
          </>
        ) : null}
        .
      </p>
      <p>
        <Link href="/#ecrire" className="inline-flex min-h-11 items-center font-semibold text-enseigne underline underline-offset-4">
          Retour au formulaire
        </Link>
      </p>
    </RootMessagePage>
  );
}
