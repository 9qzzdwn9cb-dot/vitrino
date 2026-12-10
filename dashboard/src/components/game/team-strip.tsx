import Link from "next/link";
import { CheckCircle2, Clock, Flame } from "lucide-react";

import { AgentAvatar } from "@/components/game/agent-avatar";
import { XpBar } from "@/components/game/xp-bar";
import { AGENT_THEME, type AgentGameProfile } from "@/lib/game";
import type { AgentName } from "@/lib/game";

interface TeamStripProps {
  profiles: AgentGameProfile[];
  className?: string;
}


/** Mission de chaque agent en quelques mots (sous le nom). */
const MISSION: Record<AgentName, string> = {
  HUNTER: "Trouve les prospects",
  COPYWRITER: "Rédige les sites",
  OUTREACH: "Contacte les commerçants",
  CONCIERGE: "Sert les clients",
};
export function TeamStrip({ profiles, className = "" }: TeamStripProps) {
  return (
    <div className={`grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3 ${className}`}>
      {profiles.map((profile) => {
        const theme = AGENT_THEME[profile.name];
        const slug = profile.name.toLowerCase();

        return (
          <Link
            key={profile.name}
            href={`/equipe/${slug}`}
            className="group flex flex-col justify-between rounded-xl border border-border/70 bg-card p-3 shadow-xs transition hover:border-foreground/20 hover:shadow-sm"
          >
            <div className="flex items-center gap-3">
              <div className="shrink-0">
                <AgentAvatar agent={profile.name} state={profile.state} size={44} />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <h3 className="font-heading font-semibold text-sm leading-tight text-foreground group-hover:underline truncate">
                    {theme.label}
                  </h3>
                  <span className="flex items-center gap-1 text-[10px] text-muted-foreground shrink-0">
                    {profile.state === "working" && (
                      <>
                        <Flame className="size-3 text-amber-500 shrink-0" />
                        <span className="sr-only sm:not-sr-only">En mission</span>
                      </>
                    )}
                    {profile.state === "idle" && (
                      <>
                        <CheckCircle2 className="size-3 text-emerald-500 shrink-0" />
                        <span className="sr-only sm:not-sr-only">Au repos</span>
                      </>
                    )}
                    {profile.state === "sleeping" && (
                      <>
                        <Clock className="size-3 text-muted-foreground shrink-0" />
                        <span className="sr-only sm:not-sr-only">Désactivé</span>
                      </>
                    )}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground truncate">
                  {MISSION[profile.name]}
                </p>
              </div>
            </div>

            <div className="mt-2.5 pt-2 border-t border-border/40">
              {profile.playable ? (
                <XpBar level={profile.level} xpRule={profile.xpRule} />
              ) : (
                <span className="text-xs text-muted-foreground italic">Bientôt en service</span>
              )}
            </div>
          </Link>
        );
      })}
    </div>
  );
}
