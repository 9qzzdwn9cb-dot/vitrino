"use client";

import { useRef, useState } from "react";

import { cn } from "@/lib/utils";

export type TabDef = { id: string; label: string; disabled?: boolean; content: React.ReactNode };

/** Onglets accessibles (WAI-ARIA tabs) : flèches / Début / Fin, onglet mémorisé dans ?onglet=. */
export function Tabs({ tabs, initial, label }: { tabs: TabDef[]; initial: string; label: string }) {
  const firstEnabled = tabs.find((t) => !t.disabled)?.id ?? tabs[0].id;
  const start = tabs.find((t) => t.id === initial && !t.disabled)?.id ?? firstEnabled;
  const [active, setActive] = useState(start);
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  const select = (id: string, focus = false) => {
    setActive(id);
    const url = new URL(window.location.href);
    url.searchParams.set("onglet", id);
    window.history.replaceState(null, "", url);
    if (focus) refs.current[id]?.focus();
  };

  const onKey = (e: React.KeyboardEvent, index: number) => {
    const enabled = tabs.filter((t) => !t.disabled);
    const pos = enabled.findIndex((t) => t.id === tabs[index].id);
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (pos + 1) % enabled.length;
    else if (e.key === "ArrowLeft") next = (pos - 1 + enabled.length) % enabled.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = enabled.length - 1;
    if (next === null) return;
    e.preventDefault();
    select(enabled[next].id, true);
  };

  return (
    <div className="space-y-4">
      <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto border-b">
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={active === t.id}
            aria-controls={`panel-${t.id}`}
            aria-disabled={t.disabled || undefined}
            disabled={t.disabled}
            tabIndex={active === t.id ? 0 : -1}
            onClick={() => select(t.id)}
            onKeyDown={(e) => onKey(e, i)}
            className={cn(
              "-mb-px whitespace-nowrap rounded-t-md border-b-2 px-3 py-2 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
              active === t.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.id} role="tabpanel" id={`panel-${t.id}`} aria-labelledby={`tab-${t.id}`} hidden={active !== t.id} tabIndex={0} className="space-y-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          {t.content}
        </div>
      ))}
    </div>
  );
}
