import Link from "next/link";
import type { ReactNode } from "react";

import { env } from "@/lib/env";

/** Enveloppe commune des pages de l'agence (accueil, contact, confidentialité) : polices, couleurs, lien d'évitement. */
export function RootPage({ children }: { children: ReactNode }) {
  return (
    <div className="root-page flex min-h-dvh flex-col bg-white font-corps text-[18px] leading-[1.65] text-texte">
      <a
        href="#contenu"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-4 focus:py-2 focus:font-semibold focus:text-enseigne focus:outline-3 focus:outline-offset-2 focus:outline-enseigne"
      >
        Aller au contenu
      </a>
      {children}
    </div>
  );
}

/** Bande du haut : nom de la marque et lien vers le formulaire. */
export function RootHeader({ contactHref = "/#ecrire" }: { contactHref?: string }) {
  const { BRAND_NAME } = env();
  return (
    <header className="mx-auto flex w-full max-w-[1080px] items-baseline justify-between gap-4 px-6 py-[22px]">
      <Link href="/" className="font-titre text-[22px] leading-none font-bold tracking-[-0.01em] text-enseigne no-underline">
        {BRAND_NAME}
      </Link>
      <Link href={contactHref} className="inline-flex min-h-11 items-center text-[15px] text-enseigne underline underline-offset-[3px]">
        M&apos;écrire
      </Link>
    </header>
  );
}

export function RootFooter() {
  const { BRAND_NAME } = env();
  return (
    <footer className="mx-auto mt-auto flex w-full max-w-[1080px] flex-wrap items-center gap-x-[22px] gap-y-1 border-t border-filet px-6 pt-5 pb-10 text-sm text-doux">
      <span>{BRAND_NAME}</span>
      <Link href="/mentions-legales" className="inline-flex min-h-11 items-center underline underline-offset-[3px]">
        Mentions légales
      </Link>
      <Link href="/confidentialite" className="inline-flex min-h-11 items-center underline underline-offset-[3px]">
        Confidentialité
      </Link>
    </footer>
  );
}

/** Page de retour sobre (merci, erreur) : titre, texte, lien. */
export function RootMessagePage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <RootPage>
      <RootHeader />
      <main id="contenu" tabIndex={-1} className="flex-1 focus:outline-none">
        <div className="mx-auto max-w-2xl space-y-5 px-5 py-16 sm:px-8">
          <h1 className="font-titre text-4xl leading-tight font-extrabold tracking-tight text-enseigne text-balance">{title}</h1>
          {children}
        </div>
      </main>
      <RootFooter />
    </RootPage>
  );
}
