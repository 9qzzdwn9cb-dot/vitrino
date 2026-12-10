"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * Barre d'action collante en bas (mobile). Avec `watchId`, elle n'apparaît qu'une fois l'élément
 * observé (boutons du haut) sorti de l'écran. Sans JavaScript, elle reste visible.
 */
export function StickyBar({ watchId, className, children }: { watchId: string; className: string; children: ReactNode }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const target = document.getElementById(watchId);
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setVisible(!entry.isIntersecting);
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [watchId]);
  return (
    <div
      className={`${className} transition-transform duration-200 motion-reduce:transition-none ${visible ? "" : "invisible translate-y-full"}`}
      inert={!visible}
    >
      {children}
    </div>
  );
}
