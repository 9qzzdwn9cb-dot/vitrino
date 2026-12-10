import type { Metadata } from "next";
import Link from "next/link";
import { z } from "zod";

import { AutoRefresh } from "@/components/missions/auto-refresh";
import { AddBusinessFlow } from "@/components/commerces/add-business-flow";
import { parseAddResult } from "@/lib/add-business";
import { ApiError, listJobs, type Job } from "@/lib/api";
import { requireAdmin } from "@/lib/auth";
import { pageTitle } from "@/lib/brand";
import { listBusinesses } from "@/lib/businesses";
import { adminDb } from "@/lib/supabase/admin";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Ajouter un commerce") };
}

async function JobStatus({ jobId }: { jobId: string }) {
  let job: Job | undefined;
  try {
    job = (await listJobs(100)).find((j) => j.id === jobId);
  } catch (error) {
    const message = error instanceof ApiError ? error.message : "Le backend ne répond pas.";
    return (
      <p role="status" className="text-sm text-destructive">
        {message}
      </p>
    );
  }
  if (!job)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Mission introuvable (trop ancienne ?). Consultez le pipeline.
      </p>
    );

  if (job.status === "QUEUED" || job.status === "RUNNING") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <AutoRefresh active />
        Ajout en cours ({job.status === "QUEUED" ? "en attente" : "en cours"})… cette page se met à jour toute seule.
      </p>
    );
  }
  if (job.status === "FAILED") {
    return (
      <p role="status" className="text-sm whitespace-pre-line text-destructive">
        Échec de l&apos;ajout : {job.error ?? "raison inconnue"}.
      </p>
    );
  }
  const outcome = parseAddResult(job.result);
  if (outcome.kind === "created") {
    const { data } = await adminDb().from("businesses").select("id").eq("slug", outcome.slug).maybeSingle();
    return (
      <div role="status" className="space-y-2 text-sm">
        {outcome.warnings.length > 0 && (
          <ul className="space-y-1 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3">
            {outcome.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        <p>
          Fiche créée.{" "}
          {data ? (
            <Link href={`/commerces/${data.id}`} className="font-medium underline underline-offset-4">
              Ouvrir la fiche
            </Link>
          ) : (
            <Link href="/pipeline" className="font-medium underline underline-offset-4">
              Voir le pipeline
            </Link>
          )}
        </p>
      </div>
    );
  }
  if (outcome.kind === "refused")
    return (
      <p role="status" className="text-sm">
        Fiche non créée : {outcome.reason}
      </p>
    );
  return (
    <p role="status" className="text-sm text-muted-foreground">
      Mission terminée, sans résultat lisible. Consultez le pipeline.
    </p>
  );
}

export default async function AddBusinessPage({ searchParams }: PageProps<"/commerces/ajouter">) {
  await requireAdmin();
  const { job, contact } = await searchParams;
  const jobId = typeof job === "string" && z.uuid().safeParse(job).success ? job : null;

  let initialName = "";
  let contactRequestId: string | null = null;
  let contactError: string | null = null;
  if (typeof contact === "string") {
    const id = z.uuid().safeParse(contact);
    if (!id.success) contactError = "Identifiant de message invalide.";
    else {
      const { data } = await adminDb().from("contact_requests").select("id, business_name").eq("id", id.data).maybeSingle();
      if (!data) contactError = "Message de contact introuvable.";
      else {
        contactRequestId = data.id;
        initialName = data.business_name ?? "";
      }
    }
  }

  const niches = jobId ? [] : [...new Set((await listBusinesses()).map((b) => b.niche))].sort((a, b) => a.localeCompare(b, "fr"));

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4">
      <div>
        <Link href="/pipeline" className="text-xs text-muted-foreground hover:underline">
          ← Retour au pipeline
        </Link>
        <h1 className="font-heading text-xl font-bold tracking-tight">Ajouter un commerce</h1>
        <p className="text-xs text-muted-foreground">Choisissez sa fiche Google : le Hunter crée la fiche, puis vous pouvez générer le site.</p>
      </div>
      {contactError && (
        <p role="status" className="text-sm text-destructive">
          {contactError}
        </p>
      )}
      {jobId ? (
        <div className="space-y-4">
          <JobStatus jobId={jobId} />
          <Link href="/commerces/ajouter" className="text-sm underline underline-offset-4">
            Ajouter un autre commerce
          </Link>
        </div>
      ) : (
        <AddBusinessFlow initialName={initialName} contactRequestId={contactRequestId} niches={niches} />
      )}
    </main>
  );
}
