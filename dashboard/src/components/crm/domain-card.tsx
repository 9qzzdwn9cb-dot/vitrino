import Link from "next/link";

import { CertificateRefresh } from "@/components/crm/certificate-refresh";
import { CopyButton } from "@/components/crm/copy-button";
import { DomainConfirm } from "@/components/crm/domain-confirm";
import { DomainForm } from "@/components/crm/domain-form";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { callApi } from "@/lib/api";
import { CERTIFICATE_LABELS, certificateAction, parseCertificate, type Certificate, type CertificateState } from "@/lib/certificate";
import { dnsGuide, type DomainInspection, type DomainStatus, type DnsRecord } from "@/lib/dns-guide";
import { env } from "@/lib/env";
import { formatParisDate } from "@/lib/paris-date";

const STATUS_LABELS: Record<DomainStatus, string> = {
  CONNECTED: "Branché",
  PENDING: "En attente — jusqu'à 24 h",
  TO_FIX: "À corriger",
  NO_TARGET: "Cible non configurée",
};
const STATUS_CLASS: Record<DomainStatus, string> = {
  CONNECTED: "border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  PENDING: "border-amber-500/50 bg-amber-500/10",
  TO_FIX: "border-destructive/50 bg-destructive/10 text-destructive",
  NO_TARGET: "border-amber-500/50 bg-amber-500/10",
};

const CERTIFICATE_CLASS: Record<CertificateState, string> = {
  disabled: "text-muted-foreground",
  missing: "text-amber-600 dark:text-amber-400",
  pending: "text-amber-600 dark:text-amber-400",
  active: "text-emerald-600 dark:text-emerald-400",
  error: "text-destructive",
};

/** Ligne « Certificat HTTPS » (Cloudflare for SaaS) et son bouton. */
function CertificateLine({ businessId, certificate }: { businessId: string; certificate: Certificate | null }) {
  if (!certificate) {
    return <p className="text-sm text-muted-foreground">Certificat HTTPS : état indisponible (serveur ou Cloudflare injoignable).</p>;
  }
  const action = certificateAction(certificate.state);
  return (
    <div className="space-y-2 text-sm">
      <p className={`font-medium ${CERTIFICATE_CLASS[certificate.state]}`}>{CERTIFICATE_LABELS[certificate.state]}</p>
      {certificate.errors.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-destructive">
          {certificate.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      {action && <CertificateRefresh businessId={businessId} label={action === "create" ? "Demander le certificat" : "Revérifier le certificat"} />}
    </div>
  );
}

function RecordsTable({ title, records }: { title: string; records: DnsRecord[] }) {
  return (
    <div className="space-y-1">
      <h4 className="text-sm font-medium">{title}</h4>
      {records.length === 0 ? (
        <p className="text-sm text-muted-foreground">Aucun.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr className="text-muted-foreground">
                <th scope="col" className="pr-4 font-normal">Type</th>
                <th scope="col" className="pr-4 font-normal">Nom</th>
                <th scope="col" className="font-normal">Valeur</th>
              </tr>
            </thead>
            <tbody>
              {records.map((r) => (
                <tr key={`${r.type}-${r.name}-${r.value}`} className="border-t">
                  <td className="py-1 pr-4 font-mono">{r.type}</td>
                  <td className="py-1 pr-4 font-mono">{r.name}</td>
                  <td className="break-all py-1 font-mono">{r.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Carte « Domaine du client » : saisie, état du branchement et guide pas à pas. Serveur uniquement. */
export async function DomainCard({
  businessId,
  slug,
  customDomain,
  confirmedAt,
  fresh,
}: {
  businessId: string;
  slug: string;
  customDomain: string | null;
  confirmedAt: string | null;
  fresh: boolean;
}) {
  let inspection: DomainInspection | null = null;
  let certificate: Certificate | null = null;
  if (customDomain) {
    const apex = customDomain.replace(/^www\./, "");
    const [inspected, cert] = await Promise.allSettled([
      callApi<DomainInspection>(`/domains/inspect?domain=${encodeURIComponent(apex)}&fresh=${fresh ? 1 : 0}`, { timeoutMs: 8_000 }),
      callApi<unknown>(`/businesses/${encodeURIComponent(slug)}/domain/certificate`, { timeoutMs: 8_000 }),
    ]);
    inspection = inspected.status === "fulfilled" ? inspected.value : null;
    certificate = cert.status === "fulfilled" ? parseCertificate(cert.value) : null;
  }
  const guide = inspection ? dnsGuide(inspection, env().BRAND_NAME) : null;

  return (
    <Card id="domaine">
      <CardHeader>
        <CardTitle>Domaine du client</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <DomainForm businessId={businessId} current={customDomain} />

        {customDomain && !inspection && (
          <p role="status" className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
            Vérification indisponible (serveur arrêté ou DNS injoignable).
          </p>
        )}

        {customDomain && inspection && guide && (
          <div className="space-y-4 border-t pt-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className={STATUS_CLASS[inspection.status]}>
                {STATUS_LABELS[inspection.status]}
              </Badge>
              <a href={`https://${inspection.canonical}`} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">
                {inspection.canonical} ↗
              </a>
              <Link
                href={`/commerces/${businessId}?onglet=site&fresh=1#domaine`}
                className="ml-auto rounded-lg border px-3 py-1.5 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                Vérifier le branchement
              </Link>
            </div>

            <CertificateLine businessId={businessId} certificate={certificate} />

            <dl className="space-y-1">
              <div className="grid grid-cols-[8rem_1fr] gap-2">
                <dt className="text-muted-foreground">Gestionnaire DNS</dt>
                <dd>{inspection.provider.label}</dd>
              </div>
              <div className="grid grid-cols-[8rem_1fr] gap-2">
                <dt className="text-muted-foreground">Registrar</dt>
                <dd>{inspection.registrar ?? "—"}</dd>
              </div>
              <div className="grid grid-cols-[8rem_1fr] gap-2">
                <dt className="text-muted-foreground">Vérifié le</dt>
                <dd>{new Date(inspection.checkedAt).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris" })}</dd>
              </div>
            </dl>

            {inspection.problems.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-destructive">
                {inspection.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            {inspection.notes.length > 0 && (
              <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                {inspection.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            )}

            {(inspection.status === "CONNECTED" || confirmedAt) && (
              <DomainConfirm businessId={businessId} confirmedSince={confirmedAt ? (formatParisDate(confirmedAt) ?? "—") : null} />
            )}

            {inspection.status !== "CONNECTED" && (
              <>
                <div className="space-y-1">
                  <h4 className="font-medium">Étapes</h4>
                  <ol className="list-decimal space-y-1 pl-5">
                    {guide.steps.map((s) => (
                      <li key={s}>{s}</li>
                    ))}
                  </ol>
                </div>
                <RecordsTable title="Enregistrements à créer" records={guide.recordsToCreate} />
                <RecordsTable title="Enregistrements à supprimer" records={guide.recordsToRemove} />
                <p>
                  <span className="font-medium">Domaine nu : </span>
                  {guide.apexRedirect}
                </p>
                <div className="space-y-2">
                  <h4 className="font-medium">Message pour le commerçant</h4>
                  <pre className="whitespace-pre-wrap rounded-lg border bg-muted/40 p-3 font-sans">{guide.merchantMessage}</pre>
                  <CopyButton text={guide.merchantMessage} label="Copier le message pour le commerçant" />
                </div>
              </>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
