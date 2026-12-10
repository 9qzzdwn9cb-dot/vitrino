"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cn } from "cn";

import { sendChatMessage } from "@/app/(app)/equipe/discussion/actions";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

interface ChatInputProps {
  threadKey: string;
}

export function ChatInput({ threadKey }: ChatInputProps) {
  const [text, setText] = useState("");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  const isTooLong = text.length > 4000;
  const canSend = !pending && text.trim().length > 0 && !isTooLong;

  function handleSend() {
    if (!canSend) return;
    setError(null);
    startTransition(async () => {
      const res = await sendChatMessage(threadKey, text);
      if (res.ok) {
        setText("");
        router.refresh();
      } else {
        setError(res.message);
      }
    });
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  }

  return (
    <div className="border-t border-border/80 bg-background p-3 sm:p-4 space-y-2">
      <div className="space-y-1.5">
        <Label htmlFor="chat-input-textarea" className="sr-only">
          Votre message
        </Label>
        <Textarea
          id="chat-input-textarea"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Posez une question, donnez une consigne… (Entrée pour envoyer, Maj+Entrée pour saut de ligne)"
          rows={3}
          disabled={pending}
          className="resize-none text-sm"
        />
      </div>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          {pending && (
            <p role="status" className="text-xs text-muted-foreground animate-pulse font-medium">
              Les agents réfléchissent…
            </p>
          )}
          {error && (
            <p role="status" className="text-xs text-destructive font-medium">
              {error}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between sm:justify-end gap-3 w-full sm:w-auto">
          <span
            className={cn(
              "text-xs",
              isTooLong ? "font-bold text-destructive" : "text-muted-foreground"
            )}
          >
            {text.length} / 4000
          </span>
          <Button
            type="button"
            disabled={!canSend}
            onClick={handleSend}
            size="sm"
          >
            {pending ? "Envoi…" : "Envoyer"}
          </Button>
        </div>
      </div>
    </div>
  );
}
