"use client";

import { Button } from "@/components/ui/button";

/** Ouvre la fenêtre d'impression du navigateur ; masqué à l'impression. */
export function PrintButton() {
  return (
    <Button type="button" className="h-11 print:hidden" onClick={() => window.print()}>
      Imprimer
    </Button>
  );
}
