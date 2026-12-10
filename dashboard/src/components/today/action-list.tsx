import Link from "next/link";
import {
  Bell,
  BellRing,
  CalendarClock,
  Landmark,
  FilePenLine,
  MessageCircle,
  Hourglass,
  MessageCircleReply,
  Send,
  Trash2,
  TimerOff,
  Timer,
  AlarmClockOff,
  ChartColumn,
  Handshake,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { relativeTime } from "@/components/today/format";
import { nextWindowLabel } from "@/lib/sending-window";
import type { ActionKind, TodayAction } from "@/lib/today";

type Icon = React.ComponentType<{ className?: string }>;

const URGENT: ReadonlySet<ActionKind> = new Set(["REPLY", "TRIAL_OVER", "FOLLOW_UP_LATE", "COMMITMENT_LATE"]);

const META: Record<ActionKind, { label: string; icon: Icon; cta: string }> = {
  REPLY: { label: "A répondu — à recontacter", icon: MessageCircleReply, cta: "Ouvrir" },
  TRIAL_OVER: { label: "Essai terminé — passer en client ou relancer", icon: TimerOff, cta: "Décider" },
  TRIAL_ENDING: { label: "Essai bientôt fini", icon: Hourglass, cta: "Ouvrir" },
  EDIT_TO_REVIEW: { label: "Modification de site à valider", icon: FilePenLine, cta: "Valider" },
  DRAFT_TO_REVIEW: { label: "SMS à relire", icon: CalendarClock, cta: "Relire" },
  SMS_TO_SEND: { label: "SMS validé à envoyer", icon: Send, cta: "Envoyer" },
  FOLLOW_UP_LATE: { label: "Relance en retard", icon: BellRing, cta: "Ouvrir" },
  FOLLOW_UP: { label: "Relance prévue aujourd’hui", icon: Bell, cta: "Ouvrir" },
  TRIAL_MESSAGE: { label: "Message d’essai à envoyer", icon: MessageCircle, cta: "Ouvrir" },
  OBLIGATION: { label: "Obligation à traiter", icon: Landmark, cta: "Voir" },
  COMMITMENT: { label: "Délai promis à respecter", icon: Timer, cta: "Ouvrir" },
  COMMITMENT_LATE: { label: "Délai promis dépassé", icon: AlarmClockOff, cta: "Ouvrir" },
  MONTHLY_REPORT: { label: "Bilans mensuels", icon: ChartColumn, cta: "Ouvrir" },
  REFERRAL: { label: "Demandes de parrainage", icon: Handshake, cta: "Ouvrir" },
  SITE_DELETION_SOON: { label: "Suppression du site bientôt — exporter ou récupérer le client", icon: Trash2, cta: "Voir" },
};

export function ActionList({ actions, sendingWindow, now }: { actions: TodayAction[]; sendingWindow: boolean; now: Date }) {
  if (actions.length === 0) {
    return (
      <p className="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
        Rien d’urgent : aucun commerçant n’attend de réponse de votre part.
      </p>
    );
  }
  return (
    <ul className="space-y-2">
      {actions.map((a) => {
        const meta = META[a.kind];
        const Icon = meta.icon;
        const urgent = URGENT.has(a.kind);
        const grouped = (a.kind === "MONTHLY_REPORT" || a.kind === "REFERRAL") && a.links && a.links.length > 0;
        let label = grouped ? (a.businessName ?? meta.label) : meta.label;
        if (a.kind === "SMS_TO_SEND" && !sendingWindow) label += ` — ${nextWindowLabel(now) ?? "envoi en semaine 9h-19h"}`;
        const detail = a.detail;
        return (
          <li
            key={a.key}
            className={`flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border p-3 ${urgent ? "border-primary/50 bg-primary/5" : "bg-card"}`}
          >
            <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0 flex-1 basis-48">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {urgent && <Badge>urgent</Badge>}
                <span>{label}</span>
              </p>
              {grouped && (
                <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  {a.links!.map((l) => (
                    <li key={l.href}>
                      <Link href={l.href} className="underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                        {l.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              {!grouped && (
              <p className="mt-0.5 break-words text-xs text-muted-foreground">
                {[a.businessName, detail, a.kind === "OBLIGATION" || a.kind === "COMMITMENT" || a.kind === "COMMITMENT_LATE" ? null : relativeTime(a.at, now)].filter(Boolean).join(" · ")}
              </p>
              )}
            </div>
            {!grouped && (
            <Link
              href={a.href}
              className="inline-flex h-8 shrink-0 items-center rounded-lg border bg-background px-3 text-xs font-medium hover:bg-muted"
            >
              {meta.cta}
              <span className="sr-only"> : {a.businessName ?? label}</span>
            </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}
