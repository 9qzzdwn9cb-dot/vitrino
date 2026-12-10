"use client";

import { ArrowDown, ArrowUp, Star } from "lucide-react";
import { useState, useTransition } from "react";

import { saveFeaturedReviews } from "@/app/(app)/commerces/[id]/extras-actions";
import { Button } from "@/components/ui/button";
import { moveChoice, REVIEWS_MAX_CHOSEN, toggleChoice, type GoogleReview } from "@/lib/reviews-choice";

function Rating({ value }: { value: number | null }) {
  if (value === null) return <span className="text-xs text-muted-foreground">sans note</span>;
  return (
    <span className="inline-flex items-center gap-0.5 text-xs" aria-label={`${value} étoile${value > 1 ? "s" : ""} sur 5`}>
      {value} <Star className="size-3 fill-current" aria-hidden />
    </span>
  );
}

export function ReviewsCard({
  businessId,
  reviews,
  initialIds,
  missing,
}: {
  businessId: string;
  /** Avis Google de la fiche (raw_data), numérotés comme dans raw_data. */
  reviews: GoogleReview[];
  /** Avis affichés aujourd'hui, dans l'ordre. */
  initialIds: number[];
  /** Avis affichés introuvables parmi les avis Google (retirés si vous enregistrez). */
  missing: number;
}) {
  const [ids, setIds] = useState<number[]>(initialIds);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  if (reviews.length === 0) {
    return <p className="text-sm text-muted-foreground">Aucun avis Google enregistré pour ce commerce : rien à choisir.</p>;
  }

  const byId = new Map(reviews.map((r) => [r.id, r]));
  const edit = (next: number[]) => {
    setResult(null);
    setIds(next);
  };
  const submit = () =>
    startTransition(async () => {
      setResult(await saveFeaturedReviews(businessId, ids.map((id) => ({ id, text: byId.get(id)?.text ?? "" }))));
    });
  const changed = ids.join(",") !== initialIds.join(",") || missing > 0;

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Cochez jusqu&apos;à {REVIEWS_MAX_CHOSEN} avis Google à afficher sur le site. Les textes sont repris mot pour mot. Aucun avis coché : la section « Avis » disparaît du site.
      </p>
      {missing > 0 && (
        <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          {missing} avis affiché{missing > 1 ? "s" : ""} aujourd&apos;hui ne correspond{missing > 1 ? "ent" : ""} plus à un avis Google : {missing > 1 ? "ils seront retirés" : "il sera retiré"} si vous enregistrez.
        </p>
      )}

      <div className="space-y-2">
        <p className="text-sm font-medium" aria-live="polite">
          Ordre d&apos;affichage ({ids.length}/{REVIEWS_MAX_CHOSEN})
        </p>
        {ids.length === 0 ? (
          <p className="text-sm text-muted-foreground">Aucun avis affiché.</p>
        ) : (
          <ol className="space-y-2">
            {ids.map((id, i) => {
              const r = byId.get(id);
              return (
                <li key={id} className="flex items-start justify-between gap-2 rounded-lg border p-2 text-sm">
                  <span className="min-w-0">
                    <span className="font-medium">
                      {i + 1}. {r?.author}
                    </span>{" "}
                    <span className="text-muted-foreground">« {r?.text.slice(0, 90)}{(r?.text.length ?? 0) > 90 ? "…" : ""} »</span>
                  </span>
                  <span className="flex shrink-0 gap-1">
                    <Button size="icon-sm" variant="outline" aria-label={`Monter l'avis ${i + 1}`} disabled={pending || i === 0} onClick={() => edit(moveChoice(ids, i, -1))}>
                      <ArrowUp />
                    </Button>
                    <Button size="icon-sm" variant="outline" aria-label={`Descendre l'avis ${i + 1}`} disabled={pending || i === ids.length - 1} onClick={() => edit(moveChoice(ids, i, 1))}>
                      <ArrowDown />
                    </Button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Avis Google ({reviews.length})</legend>
        {ids.length >= REVIEWS_MAX_CHOSEN && (
          <p id="reviews-full" className="text-xs text-muted-foreground">
            {REVIEWS_MAX_CHOSEN} avis maximum atteints : décochez-en un pour en choisir un autre.
          </p>
        )}
        <ul className="space-y-2">
          {reviews.map((r) => {
            const checked = ids.includes(r.id);
            const full = !checked && ids.length >= REVIEWS_MAX_CHOSEN;
            const disabled = pending || r.blocked !== null || full;
            return (
              <li key={r.id}>
                <label className={`flex gap-3 rounded-lg border p-3 text-sm ${disabled && !checked ? "opacity-60" : "cursor-pointer"}`}>
                  <input
                    type="checkbox"
                    className="mt-1 size-4 shrink-0"
                    checked={checked}
                    disabled={disabled && !checked}
                    aria-describedby={r.blocked ? `review-blocked-${r.id}` : full ? "reviews-full" : undefined}
                    onChange={() => edit(toggleChoice(ids, r.id))}
                  />
                  <span className="min-w-0 space-y-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{r.author}</span>
                      <Rating value={r.rating} />
                      {r.blocked && (
                        <span id={`review-blocked-${r.id}`} className="text-xs text-muted-foreground">
                          Non affichable : {r.blocked}
                        </span>
                      )}
                    </span>
                    <span className="block whitespace-pre-wrap break-words text-muted-foreground">{r.text}</span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </fieldset>

      <Button disabled={pending || !changed} onClick={submit}>
        {pending ? "Enregistrement…" : "Enregistrer les avis"}
      </Button>
      <div role="status" aria-live="polite">
        {result && <p className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>{result.message}</p>}
      </div>
    </div>
  );
}
