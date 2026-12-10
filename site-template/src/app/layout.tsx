import type { Metadata, Viewport } from "next";
import {
  Archivo,
  Archivo_Black,
  Bebas_Neue,
  Bricolage_Grotesque,
  Cormorant_Garamond,
  DM_Sans,
  Fraunces,
  Inter,
  Instrument_Serif,
  Montserrat,
  Nunito_Sans,
  Playfair_Display,
  Schibsted_Grotesk,
  Young_Serif,
} from "next/font/google";

import { env } from "@/lib/env";

import "./globals.css";

// Polices auto-hébergées par next/font (aucun appel à Google Fonts côté visiteur).
// Seule Inter (texte courant) est préchargée ; les polices de titres ne sont
// téléchargées par le navigateur que si le thème du site les utilise.
const modern = Inter({ subsets: ["latin"], variable: "--font-modern", display: "swap" });
const classic = Playfair_Display({
  subsets: ["latin"],
  variable: "--font-classic",
  display: "swap",
  preload: false,
});
const bold = Montserrat({
  subsets: ["latin"],
  weight: ["700", "800"],
  variable: "--font-bold",
  display: "swap",
  preload: false,
});


// Polices des archétypes v2. preload: false : aucun <link rel="preload"> ; le
// navigateur ne télécharge un @font-face que si un élément de la page l'utilise,
// donc un visiteur ne reçoit que les polices de l'archétype de SON site.
// Inter (texte de 3 archétypes sur 5) est la seule préchargée, via `modern`.
const fraunces = Fraunces({ subsets: ["latin"], variable: "--font-fraunces", display: "swap", preload: false });
const nunito = Nunito_Sans({ subsets: ["latin"], variable: "--font-nunito", display: "swap", preload: false });
const cormorant = Cormorant_Garamond({
  subsets: ["latin"],
  weight: "600",
  variable: "--font-cormorant",
  display: "swap",
  preload: false,
});
const archivoBlack = Archivo_Black({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-archivo-black",
  display: "swap",
  preload: false,
});
const bebas = Bebas_Neue({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-bebas",
  display: "swap",
  preload: false,
});
const dmSans = DM_Sans({ subsets: ["latin"], variable: "--font-dm-sans", display: "swap", preload: false });

// Compositions « salon » (coiffeurs) : mêmes règles, polices non préchargées.
const bricolage = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-bricolage", display: "swap", preload: false });
const schibsted = Schibsted_Grotesk({ subsets: ["latin"], variable: "--font-schibsted", display: "swap", preload: false });

// Compositions « boulangerie » : Archivo (police variable, tous les graisses) et Young Serif (titres de « La mie »).
const archivo = Archivo({ subsets: ["latin"], variable: "--font-archivo", display: "swap", preload: false });
const youngSerif = Young_Serif({ subsets: ["latin"], weight: "400", variable: "--font-young-serif", display: "swap", preload: false });

// Signature de la lettre d'accueil (domaine racine).
const instrument = Instrument_Serif({ subsets: ["latin"], weight: "400", style: "italic", variable: "--font-instrument", display: "swap", preload: false });

const fontVariables = [modern, classic, bold, fraunces, nunito, cormorant, archivoBlack, bebas, dmSans, bricolage, schibsted, archivo, youngSerif, instrument]
  .map((font) => font.variable)
  .join(" ");

export function generateMetadata(): Metadata {
  return { title: env().BRAND_NAME };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover", // safe-area pour le bouton sticky sur iPhone
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="fr" className={`${fontVariables} antialiased`}>
      <body className="min-h-dvh bg-white font-sans text-neutral-900">{children}</body>
    </html>
  );
}
