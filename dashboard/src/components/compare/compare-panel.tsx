"use client";

import { Check, Copy } from "lucide-react";
import { useState, useTransition } from "react";

import { measureOldSite } from "@/app/(app)/commerces/[id]/compare-actions";
import { PreviewPane } from "@/components/site-edit/preview-pane";
import { Button } from "@/components/ui/button";
import type { CompareResult } from "@/lib/compare";

function Findings({ title, items }: { title: string; items: CompareResult["findings"] }) {
  return (
    <section className="space-y-2 rounded-lg border p-3">
      <h3 className="text-sm font-medium">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucun constat mesuré.</p>
      ) : (
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {items.map((f) => (
            <li key={`${f.side}-${f.kind}`}>{f.text}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Onglet « Avant / après » : capture mobile de l'ancien site (mesure Google) face à la démo. Rien n'est stocké. */
export function ComparePanel({
  slug,
  businessName,
  previewUrl,
  previewRev,
  hasOldSite,
  huntScore,
}: {
  slug: string;
  businessName: string;
  previewUrl: string;
  previewRev: string | null;
  hasOldSite: boolean;
  huntScore: number | null;
}) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<CompareResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const measure = () => {
    setError(null);
    setCopied(false);
    startTransition(async () => {
      const r = await measureOldSite(slug);
      if (r.ok) setResult(r.data);
      else setError(r.error);
    });
  };

  const copy = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.shareText);
      setCopied(true);
    } catch {
      setError("Copie impossible : sélectionnez le texte à la main.");
    }
  };

  const old = result?.oldSite ?? null;
  const oldFindings = result?.findings.filter((f) => f.side === "old") ?? [];
  const demoFindings = result?.findings.filter((f) => f.side === "demo") ?? [];

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-lg border p-3">
        <h2 className="text-sm font-medium">Avant / après</h2>
        <p className="text-sm">
          {hasOldSite
            ? `Score mobile relevé par la chasse : ${huntScore !== null ? `${huntScore}/100` : "non mesuré"}.`
            : "Pas d'ancien site : seule la nouvelle version est présentée."}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={measure} disabled={pending} aria-busy={pending}>
            {pending ? "Mesure en cours…" : "Mesurer maintenant"}
          </Button>
          <p role="status" className="text-sm text-muted-foreground">
            {pending ? "Mesure en cours, 20 à 60 secondes." : ""}
          </p>
        </div>
        {error && (
          <p role="status" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </section>

      {result && (
        <>
          <div className="space-y-4 lg:grid lg:grid-cols-2 lg:gap-6 lg:space-y-0">
            <section aria-label="Capture de l'ancien site" className="space-y-2 rounded-lg border p-3">
              <h3 className="text-sm font-medium">Site actuel (vu sur mobile)</h3>
              {old?.screenshot ? (
                // eslint-disable-next-line @next/next/no-img-element -- capture data: générée par Google, jamais optimisée
                <img
                  src={old.screenshot}
                  alt={`Capture mobile de l'ancien site de ${businessName}, telle que Google l'a chargée`}
                  className="mx-auto w-full max-w-[390px] rounded-[2rem] border-8 border-foreground/90 bg-white"
                />
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  {!old
                    ? "Pas d'ancien site à montrer."
                    : old.unreachable
                      ? "Le site actuel ne s'est pas chargé : aucune capture."
                      : "Aucune capture disponible pour cette mesure."}
                </p>
              )}
            </section>
            <PreviewPane
              baseUrl={previewUrl}
              rev={previewRev}
              businessName={businessName}
              visible
              emptyMessage="Pas encore de site généré."
            />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <Findings title="Site actuel" items={oldFindings} />
            <Findings title="Nouvelle version" items={demoFindings} />
          </div>

          <p className="text-sm">
            {!result.demo.measurable
              ? "Score de la démo : mesurable après la mise en ligne."
              : result.demo.score !== null
                ? `Score mobile de la démo : ${result.demo.score}/100.`
                : "Score de la démo : non mesuré (démo pas encore joignable par Google, ou mesure en échec)."}
          </p>

          <section className="space-y-2 rounded-lg border p-3">
            <h3 className="text-sm font-medium">Texte à partager</h3>
            <p className="whitespace-pre-wrap rounded-md bg-muted p-3 text-sm">{result.shareText}</p>
            <div className="flex items-center gap-3">
              <Button type="button" variant="outline" onClick={copy} disabled={!result.shareText}>
                {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} Copier le constat
              </Button>
              <p role="status" className="text-sm text-muted-foreground">
                {copied ? "Copié" : ""}
              </p>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
