"use client";

import { useEffect, useRef } from "react";

/**
 * Champ caché `t` : heure d'affichage du formulaire (Date.now()). Le serveur s'en sert pour
 * écarter les envois trop rapides pour un humain. Sans JavaScript, le champ reste vide : pas de contrôle.
 */
export function QuoteStamp() {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.value = String(Date.now());
  }, []);
  return <input ref={ref} type="hidden" name="t" defaultValue="" />;
}
