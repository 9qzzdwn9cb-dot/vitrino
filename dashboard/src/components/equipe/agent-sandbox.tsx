"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { updateInstructions } from "@/app/(app)/equipe/actions";
import { runSandbox } from "@/app/(app)/equipe/sandbox-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  canAdopt,
  costLabel,
  estimateLabel,
  REQUEST_MAX,
  REQUEST_MIN,
  requestRequired,
  sameInstructions,
  smsSegments,
  type ConciergeOutput,
  type CopywriterOutput,
  type OutreachOutput,
  type SandboxAgent,
  type SandboxResponse,
} from "@/lib/sandbox";

export type SandboxBusiness = { slug: string; label: string };

interface Props {
  agentId: string;
  agentName: SandboxAgent;
  enabled: boolean;
  currentInstructions: string;
  maxLength: number;
  businesses: SandboxBusiness[];
}

type Tested = { response: SandboxResponse; instructions: string };

export function AgentSandbox({ agentId, agentName, enabled, currentInstructions, maxLength, businesses }: Props) {
  const router = useRouter();
  const [text, setText] = useState(currentInstructions);
  const [slug, setSlug] = useState(businesses[0]?.slug ?? "");
  const [request, setRequest] = useState("");
  const [pending, startTransition] = useTransition();
  const [adopting, startAdopt] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<Tested | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [adopted, setAdopted] = useState<string | null>(null);

  const needsRequest = requestRequired(agentName);
  const requestLength = request.trim().length;
  const requestOk = !needsRequest || (requestLength >= REQUEST_MIN && requestLength <= REQUEST_MAX);
  const tooLong = text.length > maxLength;
  const identical = sameInstructions(text, currentInstructions);
  const canRun = !pending && !!slug && requestOk && !tooLong;
  const adoptable =
    !!tested &&
    !identical &&
    canAdopt({ testedInstructions: tested.instructions, candidateOk: tested.response.candidate !== null, currentText: text });

  function run() {
    setError(null);
    setAdopted(null);
    setConfirming(false);
    const sent = text;
    startTransition(async () => {
      const res = await runSandbox(agentName, { slug, instructions: sent, request: needsRequest ? request : null });
      if (res.ok) {
        setTested({ response: res.data, instructions: sent });
      } else {
        setTested(null);
        setError(res.message);
      }
    });
  }

  function adopt() {
    startAdopt(async () => {
      const res = await updateInstructions(agentId, text);
      setConfirming(false);
      if (res.ok) {
        setAdopted("Consigne adoptée (nouvelle version)");
        setTested(null);
        router.refresh();
      } else {
        setError(res.message);
      }
    });
  }

  if (!businesses.length) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Aucun commerce utilisable pour tester{" "}
        {agentName === "CONCIERGE" ? "(il faut un site généré)." : "(il faut des données brutes collectées)."}
      </p>
    );
  }

  return (
    <div className="space-y-4">
      {!enabled && (
        <p className="text-sm text-muted-foreground">Agent en pause : l&apos;essai fonctionne, la réactivation reste manuelle.</p>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="sandbox-instructions">Consigne d&apos;essai</Label>
        <Textarea
          id="sandbox-instructions"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setConfirming(false);
          }}
          rows={8}
          disabled={pending}
          className="font-mono text-sm leading-relaxed"
        />
        <div className="flex justify-end text-xs text-muted-foreground">
          <span className={tooLong ? "font-bold text-destructive" : ""}>
            {text.length} / {maxLength}
          </span>
        </div>
        {identical && (
          <p className="text-xs text-amber-700">
            Identique aux consignes actuelles : l&apos;essai montrera surtout la variabilité de l&apos;IA
          </p>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="sandbox-business">Commerce de test</Label>
        <select
          id="sandbox-business"
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
          disabled={pending}
          className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {businesses.map((b) => (
            <option key={b.slug} value={b.slug}>
              {b.label}
            </option>
          ))}
        </select>
      </div>

      {needsRequest && (
        <div className="space-y-1.5">
          <Label htmlFor="sandbox-request">Demande type</Label>
          <Input
            id="sandbox-request"
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            maxLength={REQUEST_MAX}
            placeholder="Changez les horaires du samedi : 8h-13h"
            disabled={pending}
          />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={run} disabled={!canRun}>
          {pending ? "Essai en cours… (jusqu'à 1 min)" : `Tester (${estimateLabel(agentName)})`}
        </Button>
        {error && (
          <p role="status" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {adopted && (
          <p role="status" className="text-sm text-emerald-700">
            {adopted}
          </p>
        )}
      </div>

      {tested && (
        <div className="space-y-3" aria-live="polite">
          <div className="grid gap-4 md:grid-cols-2">
            <Column title="Consignes actuelles" agent={tested.response} side="current" />
            <Column title="Consigne d'essai" agent={tested.response} side="candidate" />
          </div>
          <p className="text-xs text-muted-foreground">Coût de l&apos;essai : {costLabel(tested.response.cost_usd)}</p>

          {adoptable && !confirming && (
            <Button variant="outline" onClick={() => setConfirming(true)} disabled={adopting}>
              Adopter cette consigne
            </Button>
          )}
          {adoptable && confirming && (
            <div role="group" aria-label="Confirmation" className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
              <span>Remplacer les consignes actuelles par cette consigne d&apos;essai (nouvelle version) ?</span>
              <Button onClick={adopt} disabled={adopting}>
                {adopting ? "Enregistrement…" : "Confirmer"}
              </Button>
              <Button variant="outline" onClick={() => setConfirming(false)} disabled={adopting}>
                Annuler
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Column({ title, agent, side }: { title: string; agent: SandboxResponse; side: "current" | "candidate" }) {
  const errorText = agent.errors[side];
  return (
    <section className="min-w-0 space-y-2 rounded-lg border p-3" aria-label={title}>
      <h3 className="font-heading text-sm font-semibold">{title}</h3>
      {errorText && <p className="text-sm text-destructive">{errorText}</p>}
      {agent.agent === "OUTREACH" && (side === "current" ? agent.current : agent.candidate) && (
        <OutreachView out={(side === "current" ? agent.current : agent.candidate) as OutreachOutput} />
      )}
      {agent.agent === "COPYWRITER" && (side === "current" ? agent.current : agent.candidate) && (
        <CopywriterView out={(side === "current" ? agent.current : agent.candidate) as CopywriterOutput} />
      )}
      {agent.agent === "CONCIERGE" && (side === "current" ? agent.current : agent.candidate) && (
        <ConciergeView out={(side === "current" ? agent.current : agent.candidate) as ConciergeOutput} />
      )}
      {!errorText && !agent[side] && <p className="text-sm text-muted-foreground">Aucun résultat.</p>}
    </section>
  );
}

function OutreachView({ out }: { out: OutreachOutput }) {
  const segments = smsSegments(out.length);
  return (
    <div className="space-y-2 text-sm">
      <p className="whitespace-pre-wrap break-words rounded bg-muted p-2">{out.message}</p>
      <p className="text-xs text-muted-foreground">
        {out.length} caractères GSM{segments > 1 ? ` · ${segments} SMS` : ""} · angle : {out.angle}
      </p>
      {out.warnings.length > 0 && (
        <ul className="list-disc pl-5 text-xs text-amber-700">
          {out.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CopywriterView({ out }: { out: CopywriterOutput }) {
  return (
    <div className="space-y-2 text-sm">
      <p className="font-semibold break-words">{out.headline}</p>
      <p className="break-words">{out.subheadline}</p>
      <p className="text-xs">
        Bouton : <span className="font-medium">{out.cta_text}</span>
      </p>
      <div>
        <p className="text-xs font-medium text-muted-foreground">Prestations</p>
        <ul className="list-disc pl-5">
          {out.services.map((s, i) => (
            <li key={i} className="break-words">
              {s.name}
              {s.price ? ` — ${s.price}` : ""}
              {s.description ? ` : ${s.description}` : ""}
            </li>
          ))}
        </ul>
      </div>
      {out.faq.length > 0 && (
        <div>
          <p className="text-xs font-medium text-muted-foreground">FAQ</p>
          <ul className="space-y-1">
            {out.faq.map((f, i) => (
              <li key={i} className="break-words">
                <span className="font-medium">{f.question}</span> {f.answer}
              </li>
            ))}
          </ul>
        </div>
      )}
      {out.cliches.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-xs font-medium text-destructive">Clichés détectés :</span>
          {out.cliches.map((c, i) => (
            <Badge key={i} variant="destructive">
              {c}
            </Badge>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">Tentatives : {out.attempts} · photos et ancien site tels qu&apos;enregistrés (non relus)</p>
    </div>
  );
}

function ConciergeView({ out }: { out: ConciergeOutput }) {
  return (
    <div className="space-y-2 text-sm">
      <p className="break-words">{out.summary}</p>
      {out.changes.length > 0 && (
        <ul className="list-disc pl-5">
          {out.changes.map((c, i) => (
            <li key={i} className="break-words">
              {c}
            </li>
          ))}
        </ul>
      )}
      {out.unsupported.length > 0 && (
        <div>
          <p className="text-xs font-medium text-amber-700">Non pris en charge</p>
          <ul className="list-disc pl-5">
            {out.unsupported.map((u, i) => (
              <li key={i} className="break-words">
                {u}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
