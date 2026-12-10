import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { ScoreBadge, SiretPill } from "@/components/pipeline/hunter-badges";
import { leadSourceLabel } from "@/lib/add-business";
import type { BusinessCard as Business } from "@/lib/businesses";

/** +33536491234 -> 05 36 49 12 34 (numéros français) ; autres formats inchangés. */
export function formatPhone(e164: string): string {
  const fr = /^\+33([1-9])(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(e164);
  return fr ? `0${fr.slice(1).join(" ")}` : e164;
}

export function AuditBadge({ business }: { business: Pick<Business, "oldWebsiteUrl" | "auditScore"> }) {
  if (!business.oldWebsiteUrl) return <Badge variant="secondary">Aucun site actuel</Badge>;
  return <Badge variant="outline">Site actuel {business.auditScore ?? "?"}/100</Badge>;
}

function getRarity(rating: number | null): { borderClass: string; badge: React.ReactNode } {
  if (rating !== null && rating >= 4.5) {
    return {
      borderClass: "vitro-rarity-legendary",
      badge: (
        <Badge
          variant="outline"
          className="font-heading font-semibold text-[10px] py-0 px-1.5 border-amber-400/50 text-foreground bg-amber-500/10"
        >
          Légendaire
        </Badge>
      ),
    };
  }
  if (rating !== null && rating >= 4.0) {
    return {
      borderClass: "vitro-rarity-rare",
      badge: (
        <Badge
          variant="outline"
          className="font-heading font-semibold text-[10px] py-0 px-1.5 border-blue-400/50 text-foreground bg-blue-500/10"
        >
          Rare
        </Badge>
      ),
    };
  }
  return {
    borderClass: "",
    badge: <span className="text-[10px] text-muted-foreground">Commun</span>,
  };
}

export function BusinessCard({ business }: { business: Business }) {
  const rarity = getRarity(business.rating);

  return (
    <Link
      href={`/commerces/${business.id}`}
      className={`block rounded-lg border bg-card p-3 text-sm shadow-xs transition hover:border-foreground/20 hover:shadow-sm ${rarity.borderClass}`}
    >
      <div className="flex items-start justify-between gap-1.5">
        <p className="font-medium leading-snug">{business.name}</p>
        <div className="shrink-0">{rarity.badge}</div>
      </div>
      <p className="mt-0.5 text-xs text-muted-foreground">
        {business.niche}
        {business.city ? ` · ${business.city}` : ""}
      </p>
      {leadSourceLabel(business.leadSource) && <p className="mt-0.5 text-xs text-muted-foreground">{leadSourceLabel(business.leadSource)}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <AuditBadge business={business} />
        <ScoreBadge score={business.sellabilityScore} />
        <SiretPill status={business.siretStatus} />
        {business.rating !== null && (
          <span className="text-xs text-muted-foreground font-sans">
            ★ {business.rating.toLocaleString("fr-FR")} ({business.reviewCount ?? 0})
          </span>
        )}
      </div>
    </Link>
  );
}
