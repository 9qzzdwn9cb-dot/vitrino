import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { RootMessagePage } from "@/components/root/chrome";
import { ROOT_KEY } from "@/lib/host";
import { resolveSite } from "@/lib/resolve";

export async function generateStaticParams() {
  return [{ site: ROOT_KEY }];
}

export const metadata: Metadata = {
  title: "Message envoyé",
  robots: { index: false, follow: false },
};

/** Retour du formulaire de contact : domaine racine uniquement. */
export default async function ContactThanksPage({ params }: PageProps<"/[site]/contact/merci">) {
  const resolved = await resolveSite((await params).site, "/contact/merci");
  if (resolved?.kind !== "root") notFound();

  return (
    <RootMessagePage title="Merci, votre message est envoyé">
      <p role="status" className="text-lg leading-relaxed">
        Nous l&apos;avons bien reçu et nous vous répondons personnellement.
      </p>
      <p>
        <Link href="/" className="inline-flex min-h-11 items-center font-semibold text-enseigne underline underline-offset-4">
          Retour à l&apos;accueil
        </Link>
      </p>
    </RootMessagePage>
  );
}
