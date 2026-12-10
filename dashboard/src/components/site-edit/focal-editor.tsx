"use client";

import { Crosshair } from "lucide-react";
import { useState, useTransition } from "react";

import { saveFocalPoints } from "@/app/(app)/commerces/[id]/focal-actions";
import { Button } from "@/components/ui/button";
import { CENTER, nudgePoint, objectPosition, pointFromClick, type FocalMap, type FocalPoint, type SitePhoto } from "@/lib/focal";

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

function same(a: FocalMap, b: FocalMap): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => b[k] && a[k].x === b[k].x && a[k].y === b[k].y);
}

export function FocalEditor({ businessId, photos, initial }: { businessId: string; photos: SitePhoto[]; initial: FocalMap }) {
  const [points, setPoints] = useState<FocalMap>(initial);
  const [selected, setSelected] = useState(0);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const photo = photos[Math.min(selected, photos.length - 1)];
  if (!photo) return null;
  const point: FocalPoint | undefined = points[photo.url];
  const current = point ?? CENTER;
  const dirty = !same(points, initial);

  const place = (next: FocalPoint) => {
    setResult(null);
    setPoints((prev) => ({ ...prev, [photo.url]: next }));
  };
  const reset = () => {
    setResult(null);
    setPoints((prev) => {
      const { [photo.url]: _removed, ...rest } = prev;
      void _removed;
      return rest;
    });
  };
  const submit = () =>
    startTransition(async () => {
      setResult(await saveFocalPoints(businessId, points));
    });

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        Cliquez sur ce qui doit rester visible quand la photo est recadrée (visage, produit). Au clavier : flèches, pas de 5 %.
      </p>

      <ul className="flex flex-wrap gap-2" aria-label="Photos du site">
        {photos.map((p, i) => (
          <li key={p.url}>
            <button
              type="button"
              onClick={() => setSelected(i)}
              aria-pressed={i === selected}
              aria-label={`${p.roles.join(", ")}${points[p.url] ? " (cadrée)" : ""}`}
              className={`block size-14 overflow-hidden rounded-lg border outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${
                i === selected ? "ring-2 ring-primary" : "opacity-80 hover:opacity-100"
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt="" loading="lazy" className="size-full object-cover" style={{ objectPosition: objectPosition(points[p.url]) }} />
            </button>
          </li>
        ))}
      </ul>

      <p className="text-sm font-medium">{photo.roles.join(" · ")}</p>

      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
        <button
          type="button"
          aria-label={`Point de cadrage de la photo ${photo.roles.join(", ")} : ${current.x} % horizontalement, ${current.y} % verticalement. Cliquer pour déplacer, flèches du clavier pour ajuster.`}
          onClick={(event) => {
            // Entrée/Espace déclenchent un clic sans position (detail = 0) : on ne déplace pas le point.
            if (event.detail === 0) return;
            place(pointFromClick(event.currentTarget.getBoundingClientRect(), event.clientX, event.clientY));
          }}
          onKeyDown={(event) => {
            const arrow = ARROWS[event.key];
            if (!arrow) return;
            event.preventDefault();
            place(nudgePoint(current, arrow[0], arrow[1]));
          }}
          className="relative block w-full max-w-sm cursor-crosshair overflow-hidden rounded-lg border bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photo.url} alt="" className="block h-auto w-full select-none" draggable={false} />
          <span
            aria-hidden
            className="pointer-events-none absolute size-8 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-primary/30 shadow-[0_0_0_2px_rgba(0,0,0,0.6)] transition-[left,top] motion-reduce:transition-none"
            style={{ left: `${current.x}%`, top: `${current.y}%` }}
          >
            <Crosshair className="size-full p-1 text-white" />
          </span>
        </button>

        <div className="flex items-start gap-3">
          <figure className="space-y-1">
            <div className="aspect-[9/16] w-20 overflow-hidden rounded-md border bg-muted">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.url} alt="" className="size-full object-cover" style={{ objectPosition: objectPosition(point) }} />
            </div>
            <figcaption className="text-xs text-muted-foreground">Mobile</figcaption>
          </figure>
          <figure className="space-y-1">
            <div className="aspect-[4/3] w-32 overflow-hidden rounded-md border bg-muted">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={photo.url} alt="" className="size-full object-cover" style={{ objectPosition: objectPosition(point) }} />
            </div>
            <figcaption className="text-xs text-muted-foreground">Cartes et galerie (4:3)</figcaption>
          </figure>
        </div>
      </div>

      <p className="text-xs text-muted-foreground" aria-live="polite">
        {point ? `Point : ${point.x} % / ${point.y} %` : "Centrée (par défaut)"}
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" disabled={pending || !point} onClick={reset}>
          Recentrer
        </Button>
        <Button size="sm" disabled={pending || !dirty} onClick={submit}>
          Enregistrer le cadrage
        </Button>
      </div>
      {result && (
        <p role="status" className={`text-sm ${result.ok ? "text-foreground" : "text-destructive"}`}>
          {result.message}
        </p>
      )}
    </div>
  );
}
