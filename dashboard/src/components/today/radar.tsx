import Link from "next/link";
import { Eye, Flame, MoonStar, Phone, Sparkles, Thermometer, type LucideIcon } from "lucide-react";

import { CallDoneButton } from "@/components/today/call-done-button";
import { relativeTime } from "@/components/today/format";
import { formatPhone } from "@/components/pipeline/business-card";
import { isSendingWindow, nextWindowLabel } from "@/lib/sending-window";
import type { RadarHeat, RadarItem } from "@/lib/radar";

const MAX_CARDS = 5;

const HEAT: Record<RadarHeat, { label: string; icon: LucideIcon; className: string }> = {
  BRULANT: { label: "Brûlant", icon: Flame, className: "border-destructive/50 bg-destructive/10 text-destructive" },
  CHAUD: { label: "Chaud", icon: Thermometer, className: "border-primary/50 bg-primary/10 text-foreground" },
  TIEDE: { label: "Tiède", icon: Eye, className: "bg-muted text-muted-foreground" },
  SILENCIEUX: { label: "Essai silencieux", icon: MoonStar, className: "border-dashed bg-background text-foreground" },
  ACTIF: { label: "Essai actif", icon: Sparkles, className: "bg-muted text-muted-foreground" },
};

function Card({ item, now, inWindow }: { item: RadarItem; now: Date; inWindow: boolean }) {
  const heat = HEAT[item.heat];
  const Icon = heat.icon;
  const place = [item.niche, item.city].filter(Boolean).join(" · ");
  const detail =
    item.kind === "PROSPECT" && item.lastAt ? `ouverte ${relativeTime(item.lastAt, now)} · ${item.detail}` : item.lastAt ? `${item.detail} · dernière visite ${relativeTime(item.lastAt, now)}` : `${item.detail} · jamais visité`;
  return (
    <li className="space-y-2 rounded-xl border bg-card p-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1 basis-48">
          <Link href={`/commerces/${item.businessId}`} className="text-sm font-medium underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-ring">
            {item.name}
          </Link>
          {place && <p className="text-xs text-muted-foreground">{place}</p>}
        </div>
        <span className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${heat.className}`}>
          <Icon className="size-3.5" aria-hidden />
          {heat.label}
        </span>
      </div>
      <p className="break-words text-xs text-muted-foreground">{detail}</p>
      <div className="flex flex-wrap items-start gap-2">
        {item.phone && /^\+\d{8,15}$/.test(item.phone) &&
          (inWindow ? (
            <a
              href={`tel:${item.phone}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border bg-background px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <Phone className="size-4" aria-hidden />
              Appeler {formatPhone(item.phone)}
              <span className="sr-only"> : {item.name}</span>
            </a>
          ) : (
            <p role="status" className="text-xs text-muted-foreground">
              Appel possible {nextWindowLabel(now) ?? "en semaine de 9 h à 19 h"}
            </p>
          ))}
        <CallDoneButton businessId={item.businessId} name={item.name} label="J’ai appelé" />
      </div>
    </li>
  );
}

/** Prospects chauds (démo ouverte après le SMS) et essais à surveiller. Server Component ; seul « J’ai appelé » est client. */
export function Radar({ items, now, unavailable = false }: { items: RadarItem[]; now: Date; unavailable?: boolean }) {
  if (unavailable) return <p className="text-sm text-muted-foreground">Radar indisponible : les visites des démos ne peuvent pas être lues pour l’instant.</p>;
  if (items.length === 0) return <p className="text-sm text-muted-foreground">Aucun prospect chaud pour l’instant.</p>;
  const inWindow = isSendingWindow(now);
  const rest = items.slice(MAX_CARDS);
  return (
    <div className="space-y-2">
      <ul className="space-y-2" aria-label="Prospects chauds">
        {items.slice(0, MAX_CARDS).map((i) => (
          <Card key={i.businessId} item={i} now={now} inWindow={inWindow} />
        ))}
      </ul>
      {rest.length > 0 && (
        <details className="space-y-2">
          <summary className="cursor-pointer text-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            Voir {rest.length === 1 ? "l’autre" : `les ${rest.length} autres`}
          </summary>
          <ul className="space-y-2 pt-2">
            {rest.map((i) => (
              <Card key={i.businessId} item={i} now={now} inWindow={inWindow} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
