"use client";

import { useEffect, useRef } from "react";

import { ChatProposalCard } from "@/components/chat/chat-proposal-card";
import { AgentAvatar } from "@/components/game/agent-avatar";
import { Badge } from "@/components/ui/badge";
import type { ChatMessage } from "@/lib/chat";

const KNOWN_AGENTS = ["HUNTER", "COPYWRITER", "OUTREACH", "CONCIERGE"] as const;
type KnownAgent = (typeof KNOWN_AGENTS)[number];

function isKnownAgent(name: string | null | undefined): name is KnownAgent {
  return typeof name === "string" && (KNOWN_AGENTS as readonly string[]).includes(name);
}

const dateFr = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Europe/Paris",
});

interface ChatThreadProps {
  messages: ChatMessage[];
}

export function ChatThread({ messages }: ChatThreadProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const isFirstRender = useRef(true);

  useEffect(() => {
    if (isFirstRender.current) {
      isFirstRender.current = false;
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
      }
    } else {
      // Défile uniquement le fil (scrollIntoView ferait défiler toute la page sous l'en-tête).
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
    }
  }, [messages]);

  return (
    <div
      ref={scrollRef}
      role="log"
      aria-live="polite"
      aria-label="Fil de discussion"
      className="flex-1 overflow-y-auto p-4 space-y-4 min-h-[360px] max-h-[600px]"
    >
      {messages.length === 0 ? (
        <div className="flex h-64 flex-col items-center justify-center p-6 text-center text-muted-foreground">
          <p className="text-sm font-medium text-foreground">Aucun message pour l&apos;instant</p>
          <p className="mt-1 text-xs max-w-sm">
            Posez une question à l&apos;équipe, demandez un bilan ou une nouvelle consigne…
          </p>
        </div>
      ) : (
        messages.map((message) => {
          const isAdmin = message.sender === "ADMIN";
          const formattedDate = dateFr.format(new Date(message.createdAt));

          if (isAdmin) {
            return (
              <div key={message.id} className="flex justify-end">
                <div className="max-w-[85%] sm:max-w-[75%] rounded-2xl rounded-br-xs bg-primary px-4 py-2.5 text-primary-foreground shadow-xs">
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                    {message.content}
                  </p>
                  <div className="mt-1 flex items-center justify-end gap-1.5 text-[11px] text-primary-foreground/75">
                    <span>{formattedDate}</span>
                  </div>
                </div>
              </div>
            );
          }

          return (
            <div key={message.id} className="flex items-start gap-2.5 justify-start">
              {isKnownAgent(message.agentName) && (
                <div className="shrink-0 mt-1">
                  <AgentAvatar agent={message.agentName} state="idle" size={28} />
                </div>
              )}
              <div className="max-w-[85%] sm:max-w-[75%] space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <Badge variant="secondary" className="font-semibold text-xs">
                    {message.agentDisplayName ?? message.agentName ?? "Agent"}
                  </Badge>
                  <span>{formattedDate}</span>
                  {message.costUsd > 0 && (
                    <span className="font-mono">
                      · {message.costUsd.toFixed(4)} $
                    </span>
                  )}
                </div>

                <div className="rounded-2xl rounded-bl-xs border border-border/70 bg-muted/40 px-4 py-2.5 text-foreground shadow-xs">
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                    {message.content}
                  </p>

                  {message.proposal && (
                    <ChatProposalCard
                      messageId={message.id}
                      proposal={message.proposal}
                      proposalStatus={message.proposalStatus}
                      agentDisplayName={message.agentDisplayName ?? message.agentName ?? "l'agent"}
                    />
                  )}
                </div>
              </div>
            </div>
          );
        })
      )}
      <div ref={bottomRef} />
    </div>
  );
}
