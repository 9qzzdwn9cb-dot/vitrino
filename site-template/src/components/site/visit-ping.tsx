"use client";

import { useEffect } from "react";

const SEEN = "vitro-visite";
const PREVIEW = "vitro-apercu";

/**
 * Signale une visite (une fois par session d'onglet) pour le QG Vitro.
 * Exclut les aperçus du QG (?apercu=1, mémorisé pour la session) ; les aperçus de lien
 * (SMS, messageries) n'exécutent pas de JavaScript et ne sont donc jamais comptés.
 */
export function VisitPing() {
  useEffect(() => {
    try {
      if (new URLSearchParams(window.location.search).has("apercu")) sessionStorage.setItem(PREVIEW, "1");
      if (sessionStorage.getItem(PREVIEW) || sessionStorage.getItem(SEEN)) return;
      sessionStorage.setItem(SEEN, "1");
    } catch {
      return; // stockage bloqué : on ne compte pas plutôt que de compter en double
    }
    if (!navigator.sendBeacon?.("/api/visite")) {
      void fetch("/api/visite", { method: "POST", keepalive: true }).catch(() => undefined);
    }
  }, []);
  return null;
}
