import type { Metadata } from "next";
import Link from "next/link";
import { cn } from "cn";

import { ChatInput } from "@/components/chat/chat-input";
import { ChatThread } from "@/components/chat/chat-thread";
import { Badge } from "@/components/ui/badge";
import { pageTitle } from "@/lib/brand";
import { requireAdmin } from "@/lib/auth";
import { getThread, listChatTargets, type ChatTarget } from "@/lib/chat";

export async function generateMetadata(): Promise<Metadata> {
  await requireAdmin();
  return { title: pageTitle("Discussion avec l'équipe") };
}

interface DiscussionPageProps {
  searchParams: Promise<{ fil?: string | string[] | undefined }>;
}

export default async function DiscussionPage({ searchParams }: DiscussionPageProps) {
  await requireAdmin();

  const { fil } = await searchParams;
  const rawKey = typeof fil === "string" ? fil : Array.isArray(fil) ? fil[0] : undefined;

  const targets = await listChatTargets();
  const validTarget = targets.find((t) => t.key === rawKey);
  const selectedKey = validTarget ? validTarget.key : "TEAM";
  const currentTarget = validTarget ?? targets.find((t) => t.key === "TEAM") ?? targets[0];

  const messages = await getThread(selectedKey);

  const teamTargets = targets.filter((t) => t.kind === "TEAM");
  const groupTargets = targets.filter((t) => t.kind === "GROUP");
  const agentTargets = targets.filter((t) => t.kind === "AGENT");

  function renderTargetLink(target: ChatTarget) {
    const isSelected = target.key === selectedKey;
    const isDisabledAgent = target.kind === "AGENT" && !target.enabled;

    return (
      <Link
        key={target.key}
        href={`/equipe/discussion?fil=${encodeURIComponent(target.key)}`}
        aria-current={isSelected ? "page" : undefined}
        className={cn(
          "flex flex-col gap-0.5 rounded-lg p-2.5 text-left text-sm transition-colors",
          isSelected
            ? "bg-primary text-primary-foreground shadow-xs"
            : "hover:bg-muted text-foreground",
          isDisabledAgent && !isSelected && "opacity-60 text-muted-foreground",
          isDisabledAgent && isSelected && "opacity-85"
        )}
      >
        <div className="flex items-center justify-between gap-1.5">
          <span className="font-medium truncate">{target.label}</span>
          {isDisabledAgent && (
            <span
              className={cn(
                "shrink-0 text-[11px]",
                isSelected ? "text-primary-foreground/80 font-normal" : "text-muted-foreground italic"
              )}
            >
              désactivé
            </span>
          )}
        </div>
        {target.description && (
          <p
            className={cn(
              "text-xs line-clamp-1",
              isSelected ? "text-primary-foreground/75" : "text-muted-foreground"
            )}
          >
            {target.description}
          </p>
        )}
      </Link>
    );
  }

  return (
    <main className="mx-auto max-w-6xl space-y-4 p-4">
      <div>
        <Link
          href="/equipe"
          className="text-sm text-muted-foreground hover:underline inline-flex items-center gap-1 mb-1"
        >
          ← Équipe
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Discussion avec l&apos;équipe</h1>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[280px_minmax(0,1fr)] items-start gap-4">
        {/* Colonne gauche (en haut sur mobile) : liste des cibles */}
        <aside
          aria-label="Cibles de discussion"
          className="flex flex-col gap-4 rounded-xl border border-border/80 bg-card p-3 max-h-72 md:max-h-[calc(100vh-10rem)] md:sticky md:top-20 overflow-y-auto shadow-xs"
        >
          {/* Toute l'équipe */}
          {teamTargets.length > 0 && (
            <section className="space-y-1">
              <h2 className="px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Toute l&apos;équipe
              </h2>
              <div className="space-y-0.5">
                {teamTargets.map((target) => renderTargetLink(target))}
              </div>
            </section>
          )}

          {/* Groupes */}
          {groupTargets.length > 0 && (
            <section className="space-y-1">
              <h2 className="px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Groupes
              </h2>
              <div className="space-y-0.5">
                {groupTargets.map((target) => renderTargetLink(target))}
              </div>
            </section>
          )}

          {/* Agents */}
          {agentTargets.length > 0 && (
            <section className="space-y-1">
              <h2 className="px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Agents
              </h2>
              <div className="space-y-0.5">
                {agentTargets.map((target) => renderTargetLink(target))}
              </div>
            </section>
          )}
        </aside>

        {/* Colonne droite : fil et champ de saisie */}
        <section
          aria-label={`Fil de discussion : ${currentTarget.label}`}
          className="flex flex-col rounded-xl border border-border/80 bg-card shadow-xs overflow-hidden min-w-0"
        >
          {/* En-tête de la discussion sélectionnée */}
          <header className="border-b border-border/80 bg-muted/20 px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold tracking-tight truncate">
                  {currentTarget.label}
                </h2>
                {currentTarget.kind === "AGENT" && (
                  <Badge
                    variant={currentTarget.enabled ? "default" : "destructive"}
                    className="text-[11px] shrink-0"
                  >
                    {currentTarget.enabled ? "Actif" : "Désactivé"}
                  </Badge>
                )}
                {currentTarget.kind === "GROUP" && (
                  <Badge variant="secondary" className="text-[11px] shrink-0">
                    Groupe
                  </Badge>
                )}
                {currentTarget.kind === "TEAM" && (
                  <Badge variant="secondary" className="text-[11px] shrink-0">
                    Équipe
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5 line-clamp-1">
                {currentTarget.description}
              </p>
            </div>
          </header>

          {/* Fil des messages */}
          <ChatThread key={selectedKey} messages={messages} />

          {/* Champ de saisie */}
          <ChatInput key={selectedKey} threadKey={selectedKey} />
        </section>
      </div>
    </main>
  );
}
