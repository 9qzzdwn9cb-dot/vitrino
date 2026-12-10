"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";

import { approveDrafts } from "@/app/(app)/messages/actions";
import { DraftCard, type DraftHandle, type DraftView } from "@/components/messages/draft-card";
import { Button } from "@/components/ui/button";

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function isInteractive(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && target.closest("button, a, [role='button']") !== null;
}

/** File « À relire » : navigation et actions au clavier, validation par lot des brouillons sans alerte. */
export function ReviewQueue({ drafts }: { drafts: DraftView[] }) {
  const [activeId, setActiveId] = useState<string | null>(drafts[0]?.taskId ?? null);
  const [lastIndex, setLastIndex] = useState(0);
  const [announce, setAnnounce] = useState("");
  const [confirmApprove, setConfirmApprove] = useState<string | null>(null);
  const [editedIds, setEditedIds] = useState<ReadonlySet<string>>(new Set());
  const [confirmBatch, setConfirmBatch] = useState(false);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);
  const [batchPending, startBatch] = useTransition();
  const handles = useRef(new Map<string, DraftHandle>());
  const wrappers = useRef(new Map<string, HTMLDivElement>());
  const busy = useRef(false);
  const confirmRef = useRef<string | null>(null);
  const announceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const count = drafts.length;
  // Carte active suivie par identifiant : si elle disparaît, la suivante (ou la précédente si c'était la dernière) la remplace.
  const found = drafts.findIndex((d) => d.taskId === activeId);
  const index = found >= 0 ? found : Math.min(lastIndex, Math.max(count - 1, 0));
  const activeTaskId = drafts[index]?.taskId ?? null;
  if (found >= 0 && found !== lastIndex) setLastIndex(found);
  if (activeTaskId !== activeId) setActiveId(activeTaskId);
  if (confirmApprove !== null && confirmApprove !== activeTaskId) setConfirmApprove(null);

  const state = useRef({ drafts, index });
  useEffect(() => {
    state.current = { drafts, index };
    confirmRef.current = confirmApprove;
  });

  const onEditedChange = useCallback((taskId: string, edited: boolean) => {
    setEditedIds((prev) => {
      if (prev.has(taskId) === edited) return prev;
      const next = new Set(prev);
      if (edited) next.add(taskId);
      else next.delete(taskId);
      return next;
    });
  }, []);

  const baseEligible = drafts.filter((d) => !d.blockReason && d.alerts.length === 0);
  const anyEdited = drafts.some((d) => editedIds.has(d.taskId));
  const eligible = baseEligible.filter((d) => !editedIds.has(d.taskId)).map((d) => d.taskId);

  // Annonce lue même si le texte est identique à la précédente : on vide puis on remplit au tick suivant.
  const say = useCallback((text: string) => {
    if (announceTimer.current) clearTimeout(announceTimer.current);
    setAnnounce("");
    announceTimer.current = setTimeout(() => setAnnounce(text), 60);
  }, []);
  useEffect(
    () => () => {
      if (announceTimer.current) clearTimeout(announceTimer.current);
    },
    [],
  );

  const scrollTo = useCallback((el: HTMLElement | undefined) => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, []);

  const move = useCallback(
    (to: number) => {
      const list = state.current.drafts;
      if (list.length === 0) return;
      const next = Math.max(0, Math.min(list.length - 1, to));
      setActiveId(list[next].taskId);
      scrollTo(wrappers.current.get(list[next].taskId));
    },
    [scrollTo],
  );

  // Si la carte active a disparu (approbation, rejet, changement d'ordre), le focus passe à la nouvelle carte active.
  const lastActive = useRef<string | null>(activeTaskId);
  useEffect(() => {
    const previous = lastActive.current;
    lastActive.current = activeTaskId;
    if (!previous || previous === activeTaskId || !activeTaskId) return;
    if (drafts.some((d) => d.taskId === previous)) return;
    const el = wrappers.current.get(activeTaskId);
    el?.focus({ preventScroll: true });
    scrollTo(el);
  }, [activeTaskId, drafts, scrollTo]);

  useEffect(() => {
    const onKey = async (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const { drafts: list, index: current } = state.current;
      const active = list[current];
      if (!active) return;
      const handle = handles.current.get(active.taskId);

      if (e.key === "Escape") {
        if (e.target instanceof HTMLTextAreaElement && wrappers.current.get(active.taskId)?.contains(e.target)) {
          e.target.blur();
          wrappers.current.get(active.taskId)?.focus({ preventScroll: true });
        } else if (handle?.isConfirmingReject()) {
          handle.cancelReject();
          say("Rejet annulé");
        } else if (confirmRef.current === active.taskId) {
          confirmRef.current = null;
          setConfirmApprove(null);
          say("Approbation annulée");
        }
        return;
      }
      if (isEditable(e.target)) return;

      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      // Touche maintenue : seules les flèches se répètent, jamais une approbation ou un rejet.
      if (e.repeat && key !== "ArrowDown" && key !== "ArrowUp" && key !== "j" && key !== "k") return;
      // Une action est en cours : on ignore toute touche d'action (Entrée, X, E).
      if (busy.current && (key === "Enter" || key === "x" || key === "e")) return;
      if (key === "ArrowDown" || key === "j") {
        e.preventDefault();
        move(current + 1);
      } else if (key === "ArrowUp" || key === "k") {
        e.preventDefault();
        move(current - 1);
      } else if (key === "e") {
        e.preventDefault();
        handle?.focusText();
      } else if (key === "x") {
        e.preventDefault();
        if (!handle) return;
        if (handle.isConfirmingReject()) await finish(() => handle.confirmReject(), "Rejeté");
        else {
          handle.requestReject();
          say(`Rejeter ${active.businessName} ? Appuyez de nouveau sur X pour confirmer, Échap pour annuler.`);
        }
      } else if (key === "Enter") {
        if (isInteractive(e.target) || !handle) return;
        e.preventDefault();
        if (handle.isConfirmingReject()) await finish(() => handle.confirmReject(), "Rejeté");
        else if (active.alerts.length > 0 && confirmRef.current !== active.taskId) {
          confirmRef.current = active.taskId;
          setConfirmApprove(active.taskId);
          say(`Alertes : ${active.alerts.join(", ")}. Appuyez de nouveau sur Entrée pour approuver quand même, Échap pour annuler.`);
        } else {
          confirmRef.current = null;
          setConfirmApprove(null);
          await finish(() => handle.approve(), "Approuvé");
        }
      }
    };
    const finish = async (action: () => Promise<{ ok: boolean; message: string }>, okLabel: string) => {
      if (busy.current) return; // une action à la fois : vérifié AVANT de lancer l'appel serveur
      busy.current = true;
      try {
        const res = await action();
        say(res.ok ? okLabel : res.message);
      } finally {
        busy.current = false;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [move, say]);

  const runBatch = () => {
    setConfirmBatch(false);
    startBatch(async () => {
      const res = await approveDrafts(eligible.slice(0, 50));
      setBatchMessage(res.message);
      say(res.message);
    });
  };

  return (
    <div className="space-y-3">
      <p className="hidden text-xs text-muted-foreground md:block">
        Clavier : <kbd>↑</kbd>/<kbd>↓</kbd> ou <kbd>j</kbd>/<kbd>k</kbd> naviguer · <kbd>Entrée</kbd> approuver · <kbd>E</kbd> modifier
        le texte (<kbd>Échap</kbd> pour sortir) · <kbd>X</kbd> rejeter (deux fois pour confirmer)
      </p>

      {baseEligible.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {confirmBatch && !anyEdited ? (
            <>
              <Button size="sm" disabled={batchPending} onClick={runBatch}>
                Confirmer : approuver {eligible.length} message{eligible.length > 1 ? "s" : ""}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmBatch(false)}>
                Annuler
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={batchPending || anyEdited || eligible.length === 0}
              aria-describedby="batch-help"
              onClick={() => setConfirmBatch(true)}
            >
              Approuver les {eligible.length} sans alerte
            </Button>
          )}
          <span id="batch-help" className="text-xs text-muted-foreground">
            {anyEdited
              ? "Désactivé : enregistrez ou annulez d'abord les modifications de texte non enregistrées."
              : "N'envoie rien : l'envoi reste manuel."}
          </span>
        </div>
      )}
      {batchMessage && <p className="text-sm text-muted-foreground">{batchMessage}</p>}

      <p role="status" aria-live="polite" className="sr-only">
        {announce}
      </p>

      {drafts.map((d) => (
        <div
          key={d.taskId}
          ref={(el) => {
            if (el) wrappers.current.set(d.taskId, el);
            else wrappers.current.delete(d.taskId);
          }}
          tabIndex={-1}
          aria-current={d.taskId === activeTaskId ? "true" : undefined}
          onFocusCapture={() => setActiveId(d.taskId)}
          onClick={() => setActiveId(d.taskId)}
          className={`rounded-xl outline-none transition-shadow ${d.taskId === activeTaskId ? "ring-2 ring-ring ring-offset-2 ring-offset-background" : ""}`}
        >
          <DraftCard
            draft={d}
            onEditedChange={onEditedChange}
            handleRef={(h) => {
              if (h) handles.current.set(d.taskId, h);
              else handles.current.delete(d.taskId);
            }}
          />
          {confirmApprove === d.taskId && (
            <p className="mt-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
              Alertes : {d.alerts.join(", ")}. Appuyez de nouveau sur Entrée pour approuver quand même, Échap pour annuler.
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
