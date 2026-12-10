"use client";

import { ArrowDown, ArrowUp, Eye, EyeOff } from "lucide-react";
import { useState, useTransition } from "react";

import { saveLayout } from "@/app/(app)/commerces/[id]/layout-actions";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  ARCHETYPES,
  ARCHETYPE_LABELS,
  COMPOSITIONS,
  COMPOSITION_LABELS,
  OPTIONAL_TYPES,
  SECTION_LABELS,
  SECTION_VARIANTS,
  defaultLayout,
  sectionBlockedReason,
  validateLayout,
  variantBlockedReason,
  type Archetype,
  type Composition,
  type Layout,
  type LayoutFacts,
  type LayoutSection,
  type SectionType,
  VARIANT_LABELS,
} from "@/lib/layout-rules";

const SELECT =
  "h-8 w-full min-w-0 rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50";

/** Garde le bandeau en 1re position, puis l'en-tête, puis l'accueil (règle du contrat). */
function normalize(sections: LayoutSection[]): LayoutSection[] {
  const banner = sections.filter((s) => s.type === "flash_banner");
  const header = sections.filter((s) => s.type === "header");
  const hero = sections.filter((s) => s.type === "hero");
  const rest = sections.filter((s) => s.type !== "flash_banner" && s.type !== "header" && s.type !== "hero");
  return [...banner, ...header, ...hero, ...rest];
}

function firstValidVariant(type: SectionType, facts: LayoutFacts): string {
  const list = SECTION_VARIANTS[type] as readonly string[];
  return list.find((v) => variantBlockedReason(type, v, facts) === null) ?? list[0];
}

export function LayoutEditor({
  businessId,
  initial,
  facts,
}: {
  businessId: string;
  /** null = site en mise en page v1. */
  initial: Layout | null;
  facts: LayoutFacts;
}) {
  const [layout, setLayout] = useState<Layout | null>(initial);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  if (!layout) {
    return (
      <div className="space-y-3">
        <p className="text-sm">Site en mise en page v1</p>
        <p className="text-sm text-muted-foreground">
          Passez en v2 pour choisir un style, l&apos;ordre des sections et leurs variantes. Rien n&apos;est modifié tant que vous n&apos;enregistrez pas.
        </p>
        <Button size="sm" onClick={() => setLayout(defaultLayout(facts))}>
          Passer en v2
        </Button>
      </div>
    );
  }

  const { sections } = layout;
  const errors = validateLayout(layout, facts);
  const hidden = OPTIONAL_TYPES.filter((t) => !sections.some((s) => s.type === t));
  const atLimit = sections.length >= 10;

  const update = (next: Partial<Layout>) => {
    setResult(null);
    setLayout({ ...layout, ...next });
  };
  const setSections = (next: LayoutSection[]) => update({ sections: normalize(next) });

  const move = (index: number, delta: -1 | 1) => {
    const next = [...sections];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    setSections(next);
  };
  const pinned = (s: LayoutSection) => s.type === "flash_banner" || s.type === "header" || s.type === "hero";
  const canMove = (index: number, delta: -1 | 1) => {
    const target = sections[index + delta];
    return !pinned(sections[index]) && target !== undefined && !pinned(target);
  };

  const show = (type: SectionType) => {
    const section: LayoutSection = { type, variant: firstValidVariant(type, facts) };
    if (type === "flash_banner") return setSections([section, ...sections]);
    if (type === "header") return setSections([section, ...sections]);
    const at = sections.findIndex((s) => s.type === "practical_info");
    setSections(at === -1 ? [...sections, section] : [...sections.slice(0, at), section, ...sections.slice(at)]);
  };

  const submit = () =>
    startTransition(async () => {
      const res = await saveLayout(businessId, {
        archetype: layout.archetype,
        accentColor: layout.accentColor,
        composition: layout.composition,
        sections: layout.sections,
      });
      // L'aperçu partagé se recharge tout seul : la révision du site change après revalidatePath.
      setResult(res);
    });

  return (
    <div>
      <div className="min-w-0 space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="layout-archetype">Style du site</Label>
            <select
              id="layout-archetype"
              className={SELECT}
              value={layout.archetype}
              disabled={pending}
              onChange={(e) => update({ archetype: e.target.value as Archetype })}
            >
              {ARCHETYPES.map((a) => (
                <option key={a} value={a}>
                  {ARCHETYPE_LABELS[a]}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="layout-accent">Couleur d&apos;accent</Label>
            <div className="flex items-center gap-2">
              <input
                id="layout-accent"
                type="color"
                value={layout.accentColor ?? "#888888"}
                disabled={pending}
                onChange={(e) => update({ accentColor: e.target.value })}
                className="h-8 w-12 cursor-pointer rounded-lg border border-input bg-transparent p-0.5 focus-visible:ring-3 focus-visible:ring-ring/50"
              />
              <span className="text-sm text-muted-foreground">{layout.accentColor ?? "Aucune"}</span>
              <Button size="sm" variant="outline" disabled={pending || layout.accentColor === null} onClick={() => update({ accentColor: null })}>
                Aucune
              </Button>
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="layout-composition">Modèle de page</Label>
          <select
            id="layout-composition"
            className={SELECT}
            value={layout.composition ?? ""}
            disabled={pending}
            aria-describedby="layout-composition-help"
            onChange={(e) => update({ composition: e.target.value === "" ? null : (e.target.value as Composition) })}
          >
            <option value="">Modules (par défaut)</option>
            {COMPOSITIONS.map((c) => (
              <option key={c} value={c}>
                {COMPOSITION_LABELS[c]}
              </option>
            ))}
          </select>
          <p id="layout-composition-help" className="text-xs text-muted-foreground">
            {layout.composition
              ? "L'ordre des sections ne s'applique pas à la page d'accueil : le modèle choisi la compose lui-même (la FAQ, le bandeau, le formulaire de devis et le pied de page restent)."
              : "Pensés pour les coiffeurs et les boulangeries. Sans modèle, la page d'accueil suit l'ordre des sections ci-dessous."}
          </p>
        </div>

        <section aria-labelledby="layout-sections" className="space-y-2">
          <h3 id="layout-sections" className="text-sm font-medium">
            Sections (de haut en bas)
          </h3>
          <ol className="space-y-2">
            {sections.map((s, i) => {
              const maskable = OPTIONAL_TYPES.includes(s.type);
              const variants = SECTION_VARIANTS[s.type] as readonly string[];
              const reason = variants
                .map((v) => (v === s.variant ? null : variantBlockedReason(s.type, v, facts)))
                .find((r) => r !== null);
              return (
                <li key={s.type} className="space-y-1 rounded-lg border p-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-28 flex-1 text-sm font-medium">{SECTION_LABELS[s.type]}</span>
                    <div className="flex items-center gap-1">
                      <Button
                        size="icon-sm"
                        variant="outline"
                        aria-label={`Monter ${SECTION_LABELS[s.type]}`}
                        disabled={pending || !canMove(i, -1)}
                        onClick={() => move(i, -1)}
                      >
                        <ArrowUp />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="outline"
                        aria-label={`Descendre ${SECTION_LABELS[s.type]}`}
                        disabled={pending || !canMove(i, 1)}
                        onClick={() => move(i, 1)}
                      >
                        <ArrowDown />
                      </Button>
                      {maskable && (
                        <Button size="sm" variant="outline" disabled={pending} onClick={() => setSections(sections.filter((x) => x.type !== s.type))}>
                          <EyeOff /> Masquer
                        </Button>
                      )}
                    </div>
                  </div>
                  {variants.length > 1 ? (
                    <div className="space-y-1">
                      <Label htmlFor={`variant-${s.type}`} className="text-xs text-muted-foreground">
                        Variante
                      </Label>
                      <select
                        id={`variant-${s.type}`}
                        className={SELECT}
                        value={s.variant}
                        disabled={pending}
                        onChange={(e) => setSections(sections.map((x) => (x.type === s.type ? { ...x, variant: e.target.value } : x)))}
                      >
                        {variants.map((v) => {
                          const blocked = variantBlockedReason(s.type, v, facts);
                          return (
                            <option key={v} value={v} disabled={blocked !== null}>
                              {VARIANT_LABELS[v] ?? v}
                              {blocked ? " (indisponible)" : ""}
                            </option>
                          );
                        })}
                      </select>
                      {reason && <p className="text-xs text-muted-foreground">{reason}</p>}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      {pinned(s) ? "Position fixe. " : ""}
                      {maskable ? "" : "Section obligatoire."}
                    </p>
                  )}
                  {variants.length > 1 && (pinned(s) || !maskable) && (
                    <p className="text-xs text-muted-foreground">
                      {pinned(s) ? "Position fixe. " : ""}
                      {maskable ? "" : "Section obligatoire."}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </section>

        {hidden.length > 0 && (
          <section aria-labelledby="layout-hidden" className="space-y-2">
            <h3 id="layout-hidden" className="text-sm font-medium">
              Sections masquées
            </h3>
            <ul className="space-y-2">
              {hidden.map((type) => {
                const blocked = sectionBlockedReason(type, facts);
                return (
                  <li key={type} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed p-2">
                    <div className="min-w-0">
                      <p className="text-sm">{SECTION_LABELS[type]}</p>
                      {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}
                    </div>
                    <Button size="sm" variant="outline" disabled={pending || blocked !== null || atLimit} onClick={() => show(type)}>
                      <Eye /> Remettre
                    </Button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {errors.length > 0 && (
          <ul role="alert" className="list-disc space-y-0.5 pl-5 text-sm text-destructive">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={pending || errors.length > 0} onClick={submit}>
            {pending ? "Enregistrement…" : "Enregistrer la mise en page"}
          </Button>
          {initial === null && (
            <Button variant="ghost" disabled={pending} onClick={() => setLayout(null)}>
              Rester en v1
            </Button>
          )}
        </div>
        <div role="status" aria-live="polite">
          {result && <p className={result.ok ? "text-sm text-emerald-500" : "text-sm text-destructive"}>{result.message}</p>}
        </div>
      </div>
    </div>
  );
}
