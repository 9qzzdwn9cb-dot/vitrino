"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";

const PREVIEW = "vitro-apercu";

const subscribe = () => () => undefined;

/** Aperçu du fondateur (?apercu=1, mémorisé pour la session, même clé que VisitPing / ClickPing). */
function readPreview(): boolean {
  try {
    return new URLSearchParams(window.location.search).has("apercu") || sessionStorage.getItem(PREVIEW) === "1";
  } catch {
    return false;
  }
}

/**
 * Site d'essai en veille : le site normal reste en arrière-plan, flouté, inerte et masqué aux lecteurs d'écran ;
 * l'encart `overlay` (rendu côté serveur) se place devant. Le fondateur en aperçu (?apercu=1) voit le site complet,
 * avec un simple bandeau d'information. La page reste identique pour tous côté serveur (cache partagé) : la
 * détection de l'aperçu se fait dans le navigateur, comme pour le comptage des visites.
 */
export function HibernationFrame({ children, overlay }: { children: ReactNode; overlay: ReactNode }) {
  const preview = useSyncExternalStore(subscribe, readPreview, () => false);

  useEffect(() => {
    try {
      if (new URLSearchParams(window.location.search).has("apercu")) sessionStorage.setItem(PREVIEW, "1");
    } catch {
      // stockage bloqué : l'aperçu reste valable pour cette page seulement
    }
  }, []);

  if (preview) {
    return (
      <>
        <p role="status" className="bg-neutral-900 px-4 py-2 text-center text-sm text-white">
          Aperçu fondateur : ce site est en veille pour les visiteurs.
        </p>
        {children}
      </>
    );
  }

  return (
    <>
      <div inert aria-hidden="true" className="pointer-events-none max-h-dvh overflow-hidden blur-[6px] select-none">
        {children}
      </div>
      {overlay}
    </>
  );
}
