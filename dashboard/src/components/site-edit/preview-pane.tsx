"use client";

import { ExternalLink, RefreshCw } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { previewSrc } from "@/lib/preview-url";

/**
 * Aperçu mobile unique de la fiche (390 × 844), partagé par tous les réglages du site.
 * Il se recharge tout seul quand `rev` change (la page serveur est rafraîchie après chaque enregistrement) ;
 * « Recharger » force un nouveau chargement. Sous lg, il est repliable (replié par défaut).
 */
export function PreviewPane({
  baseUrl,
  rev,
  businessName,
  visible,
  emptyMessage,
}: {
  baseUrl: string;
  rev: string | null;
  businessName: string;
  /** false : pas de site à montrer (aucun site généré, ou prospect écarté). */
  visible: boolean;
  emptyMessage: string;
}) {
  const [nonce, setNonce] = useState(0);
  const [open, setOpen] = useState(false);
  const panelId = useId();

  if (!visible) {
    return (
      <p role="status" className="rounded-lg border p-4 text-center text-sm text-muted-foreground lg:w-[422px]">
        {emptyMessage}
      </p>
    );
  }

  const focus =
    "outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:border-ring";

  return (
    <section
      aria-label="Aperçu mobile du site"
      className="space-y-2 rounded-lg border p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-sm font-medium">Aperçu mobile (390 px de large)</h2>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="lg:hidden"
          aria-expanded={open}
          aria-label={open ? "Replier l'aperçu mobile" : "Afficher l'aperçu mobile"}
          aria-controls={panelId}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Replier" : "Afficher"}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setNonce((n) => n + 1)}>
          <RefreshCw aria-hidden="true" /> Recharger
        </Button>
        <a
          href={baseUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={`inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[0.8rem] hover:bg-muted ${focus}`}
        >
          Ouvrir dans un onglet <ExternalLink className="size-3.5" aria-hidden="true" />
        </a>
      </div>
      <div id={panelId} className={open ? "block" : "hidden lg:block"}>
        <iframe
          loading="lazy"
          src={previewSrc(baseUrl, rev, nonce)}
          // Isolé : le site affiché ne peut ni rediriger l'onglet du dashboard ni ouvrir de formulaire.
          sandbox="allow-scripts allow-same-origin allow-popups"
          title={`Aperçu mobile du site de ${businessName}`}
          className="mx-auto h-[844px] lg:h-[min(844px,calc(100dvh-7rem))] w-[390px] max-w-full rounded-[2rem] border-8 border-foreground/90 bg-white"
        />
      </div>
    </section>
  );
}
