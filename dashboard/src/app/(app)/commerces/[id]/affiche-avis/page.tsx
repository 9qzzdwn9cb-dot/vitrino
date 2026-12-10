import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { PrintButton } from "@/components/site-edit/print-button";
import { ApiError, callApiText } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { getBusiness } from "@/lib/businesses";
import { pageTitle } from "@/lib/brand";
import { publicDemoUrl } from "@/lib/env";
import { svgDataUrl } from "@/lib/qr";
import { reviewsPublicUrl } from "@/lib/reviews-page";

export const metadata: Metadata = { title: pageTitle("Affiche à imprimer") };

// A5 portrait, marges nulles : tout le reste de l'interface (en-tête, navigation, boutons) est masqué.
const PRINT_CSS = `@page { size: A5 portrait; margin: 0; }
@media print {
  html, body { background: #fff !important; }
  .poster { width: 148mm; height: 210mm; margin: 0 !important; border: 0 !important; box-shadow: none !important; break-inside: avoid; }
}`;

export default async function ReviewsPosterPage({ params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const business = await getBusiness(id.data);
  if (!business) notFound();

  const back = (
    <Link href={`/commerces/${business.id}`} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring print:hidden">
      Retour à la fiche
    </Link>
  );

  let svg: string;
  try {
    svg = await callApiText(`/businesses/${encodeURIComponent(business.slug)}/reviews-poster.svg`, { admin: admin.email });
  } catch (error) {
    const notEnabled = error instanceof ApiError && error.status === 409;
    return (
      <main className="mx-auto max-w-xl space-y-4 p-4">
        {back}
        <p role={notEnabled ? "status" : "alert"} className="rounded-lg border p-4 text-sm">
          {notEnabled ? "Activez d'abord la page /avis (module « Page /avis » de la fiche), puis revenez ici." : `Affiche indisponible : ${error instanceof ApiError ? error.message : "erreur inconnue."}`}
        </p>
      </main>
    );
  }

  const url = reviewsPublicUrl(business.customDomain, publicDemoUrl(business.slug));
  const shown = url.replace(/^https:\/\//, "");

  return (
    <main className="mx-auto max-w-xl space-y-4 p-4 print:max-w-none print:p-0">
      <style>{PRINT_CSS}</style>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        {back}
        <PrintButton />
      </div>
      <p className="text-sm text-muted-foreground print:hidden">Aperçu de l&apos;affiche au format A5. Dans la fenêtre d&apos;impression, choisissez A5 et désactivez les en-têtes et pieds de page.</p>

      <section aria-label="Affiche" className="poster mx-auto flex aspect-[148/210] w-full max-w-md flex-col items-center justify-between gap-4 border bg-white p-8 text-center text-black shadow-sm">
        <h1 className="text-2xl font-bold leading-tight">{business.name}</h1>
        <div className="space-y-4">
          <p className="text-3xl font-bold">Votre avis compte</p>
          {/* eslint-disable-next-line @next/next/no-img-element -- data URI venant de notre backend, pas d'optimisation d'image */}
          <img src={svgDataUrl(svg)} alt={`QR code vers ${shown}`} className="mx-auto size-56 print:size-[80mm]" />
          <p className="text-lg">Scannez pour nous laisser un avis sur Google, cela nous aide beaucoup.</p>
        </div>
        <p className="break-all text-sm">{shown}</p>
      </section>
    </main>
  );
}
