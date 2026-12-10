import Link from "next/link";
import { Phone } from "lucide-react";

import { CallDoneButton } from "@/components/today/call-done-button";
import { formatPhone } from "@/components/pipeline/business-card";
import { normalizePhone } from "@/lib/hunter";
import type { CallItem } from "@/lib/call-list";

/** Numéros fixes : pas de SMS, appel direct depuis le téléphone (lien tel: natif). */
export function CallList({ items, error }: { items: CallItem[]; error: string | null }) {
  if (error) {
    return (
      <p role="status" className="rounded-xl border border-dashed p-3 text-sm text-destructive">
        {error}
      </p>
    );
  }
  if (items.length === 0) {
    return <p className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">Aucun commerce à appeler pour l’instant.</p>;
  }
  return (
    <ul className="space-y-2">
      {items.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3">
          <div className="min-w-0 flex-1 basis-48">
            <Link href={`/commerces/${c.id}`} className="text-sm font-medium underline-offset-4 hover:underline focus-visible:underline">
              {c.name}
            </Link>
            <p className="text-xs text-muted-foreground">
              {c.city ?? "Ville inconnue"}
              {c.contactName ? ` · Gérant : ${c.contactName}` : ""}
            </p>
          </div>
          <a
            href={`tel:${normalizePhone(c.phone)}`}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border bg-background px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <Phone className="size-4" aria-hidden />
            Appeler {formatPhone(normalizePhone(c.phone))}
            <span className="sr-only"> : {c.name}</span>
          </a>
          <CallDoneButton businessId={c.id} name={c.name} />
        </li>
      ))}
    </ul>
  );
}
