"use client";

import { useEffect } from "react";
import { clickKind } from "@/lib/click-kind";

const PREVIEW = "vitro-apercu";

/**
 * Compte anonymement les clics d'intention (appel, itinéraire, réservation, contact) pour le QG.
 * Un seul écouteur délégué ; une fois par type et par session d'onglet ; jamais en aperçu.
 * Ne retarde ni n'empêche jamais la navigation.
 */
export function ClickPing() {
  useEffect(() => {
    function onClick(event: MouseEvent) {
      try {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const anchor = target.closest("a");
        if (!anchor) return;
        const kind = clickKind(anchor.getAttribute("href") ?? "", anchor.getAttribute("data-track"), window.location.host);
        if (!kind) return;
        if (new URLSearchParams(window.location.search).has("apercu")) sessionStorage.setItem(PREVIEW, "1");
        if (sessionStorage.getItem(PREVIEW)) return;
        const key = `vitro-clic-${kind}`;
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, "1");
        const url = `/api/clic?k=${kind}`;
        if (!navigator.sendBeacon?.(url)) {
          void fetch(url, { method: "POST", keepalive: true }).catch(() => undefined);
        }
      } catch {
        // stockage bloqué ou erreur : on ne compte pas, la navigation continue
      }
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  return null;
}
