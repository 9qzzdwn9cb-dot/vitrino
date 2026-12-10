import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";

import { relativeTime } from "@/components/today/format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatPhone } from "@/components/pipeline/business-card";
import { pageTitle } from "@/lib/brand";
import { requireAdmin } from "@/lib/auth";
import { listCommerces } from "@/lib/crm";
import { STATUSES, STATUS_LABELS, type Status } from "@/lib/status";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Commerces") };
}

const dayFr = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris" });

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function CommercesPage({ searchParams }: PageProps<"/commerces">) {
  await requireAdmin();
  const sp = await searchParams;
  const q = one(sp.q).trim().slice(0, 100);
  const statut = one(sp.statut);
  const etiquette = one(sp.etiquette);

  const { rows, available } = await listCommerces();
  const allTags = [...new Set(rows.flatMap((r) => r.tags))].sort();
  const needle = norm(q);
  const now = new Date();

  const filtered = rows
    .filter((r) => (statut ? r.status === statut : true))
    .filter((r) => (etiquette ? r.tags.includes(etiquette) : true))
    .filter((r) => (needle ? norm([r.name, r.contactName ?? "", r.phone ?? "", r.niche, ...r.tags].join(" ")).includes(needle) : true))
    .sort((a, b) => {
      if (a.nextFollowUp && b.nextFollowUp) {
        const c = a.nextFollowUp.localeCompare(b.nextFollowUp);
        if (c !== 0) return c;
      } else if (a.nextFollowUp || b.nextFollowUp) {
        return a.nextFollowUp ? -1 : 1;
      }
      return b.lastActivity.localeCompare(a.lastActivity);
    });

  const selectCls =
    "h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

  return (
    <main className="mx-auto max-w-6xl space-y-4 p-4">
      <h1 className="text-2xl font-semibold tracking-tight">Commerces</h1>

      {!available && (
        <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          Appliquez la migration 009 dans Supabase pour activer le CRM (gérant, étiquettes, relances).
        </p>
      )}

      <form method="get" className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
        <div className="space-y-1.5">
          <Label htmlFor="f-q">Recherche</Label>
          <Input id="f-q" name="q" defaultValue={q} placeholder="nom, gérant, téléphone, métier, étiquette" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="f-statut">Statut</Label>
          <select id="f-statut" name="statut" defaultValue={statut} className={selectCls}>
            <option value="">Tous</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="f-tag">Étiquette</Label>
          <select id="f-tag" name="etiquette" defaultValue={etiquette} className={selectCls}>
            <option value="">Toutes</option>
            {allTags.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-2">
          <Button type="submit">Filtrer</Button>
          {(q || statut || etiquette) && (
            <Button variant="ghost" nativeButton={false} render={<Link href="/commerces" />}>
              Réinitialiser
            </Button>
          )}
        </div>
      </form>

      <p className="text-sm text-muted-foreground" role="status">
        {filtered.length} commerce{filtered.length > 1 ? "s" : ""} sur {rows.length}
      </p>

      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full min-w-[56rem] text-left text-sm">
          <caption className="sr-only">Liste des commerces, triée par prochaine relance puis dernière activité</caption>
          <thead className="border-b bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Commerce</th>
              <th scope="col" className="px-3 py-2 font-medium">Statut</th>
              <th scope="col" className="px-3 py-2 font-medium">Gérant</th>
              <th scope="col" className="px-3 py-2 font-medium">Téléphone</th>
              <th scope="col" className="px-3 py-2 font-medium">Étiquettes</th>
              <th scope="col" className="px-3 py-2 font-medium">Prochaine relance</th>
              <th scope="col" className="px-3 py-2 font-medium">Dernière activité</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {filtered.length === 0 && (
              <tr>
                <td colSpan={7} className="px-3 py-8 text-center text-muted-foreground">
                  Aucun commerce ne correspond.
                </td>
              </tr>
            )}
            {filtered.map((r) => {
              const overdue = r.nextFollowUp !== null && new Date(r.nextFollowUp) < now;
              return (
                <tr key={r.id} className="align-top">
                  <td className="px-3 py-2">
                    <Link href={`/commerces/${r.id}`} className="font-medium underline-offset-4 hover:underline focus-visible:underline">
                      {r.name}
                    </Link>
                    <p className="text-xs text-muted-foreground">{r.niche}</p>
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant="outline">{STATUS_LABELS[r.status as Status] ?? r.status}</Badge>
                  </td>
                  <td className="px-3 py-2">{r.contactName ?? "—"}</td>
                  <td className="whitespace-nowrap px-3 py-2">
                    {r.phone ? (
                      <a href={`tel:${r.phone}`} className="underline-offset-4 hover:underline">
                        {formatPhone(r.phone)}
                      </a>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {r.tags.length ? (
                      <ul className="flex flex-wrap gap-1">
                        {r.tags.map((t) => (
                          <li key={t} className="rounded-full border px-2 py-0.5 text-xs">
                            {t}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {r.nextFollowUp ? (
                      <span className={overdue ? "font-semibold text-destructive" : ""}>
                        {overdue && (
                          <span className="mr-1 inline-flex items-center gap-1">
                            <AlertTriangle className="size-3.5" aria-hidden /> en retard ·
                          </span>
                        )}
                        {dayFr.format(new Date(r.nextFollowUp))}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{relativeTime(r.lastActivity, now)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </main>
  );
}
