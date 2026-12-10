import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { CopyButton } from "@/components/crm/copy-button";
import { ContactCard } from "@/components/crm/contact-card";
import { FollowUpForm, FollowUpList, type FollowUpView } from "@/components/crm/follow-ups";
import { JournalForm, JournalList, type JournalView } from "@/components/crm/journal";
import { FactForm, FactList } from "@/components/crm/memory";
import { Tabs, type TabDef } from "@/components/crm/tabs";
import { BusinessMessages } from "@/components/messages/business-messages";
import { GenerateButton } from "@/components/missions/generate-button";
import { SiretAlert } from "@/components/crm/siret-alert";
import { ScoreBadge } from "@/components/pipeline/hunter-badges";
import { AuditBadge, formatPhone } from "@/components/pipeline/business-card";
import { StatusActions } from "@/components/pipeline/status-actions";
import { FaqCard } from "@/components/site-edit/faq-card";
import { ReviewsCard } from "@/components/site-edit/reviews-card";
import { FlashBannerCard } from "@/components/site-edit/flash-banner-card";
import { ModulesCard } from "@/components/site-edit/modules-card";
import { QuoteCard, type QuoteView } from "@/components/site-edit/quote-card";
import { LayoutEditor } from "@/components/site-edit/layout-editor";
import { ComparePanel } from "@/components/compare/compare-panel";
import { PreviewPane } from "@/components/site-edit/preview-pane";
import { leadSourceLabel } from "@/lib/add-business";
import { getSiteLayout } from "@/lib/layout-server";
import { getSitePhotos } from "@/lib/focal-server";
import { FocalEditor } from "@/components/site-edit/focal-editor";
import { parisToday } from "@/lib/site-extras";
import { EditPanel } from "@/components/site-edit/edit-panel";
import { DomainCard } from "@/components/crm/domain-card";
import { PlanSelect } from "@/components/crm/plan-select";
import { PhotoUploader } from "@/components/site-edit/photo-uploader";
import { VersionsList } from "@/components/site-edit/versions-list";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { relativeTime } from "@/components/today/format";
import { pageTitle } from "@/lib/brand";
import { requireAdmin } from "@/lib/auth";
import { MonthlyReportCard } from "@/components/reports/monthly-report-card";
import { getMonthlyReports } from "@/lib/monthly-report-server";
import { MerchantLinkCard } from "@/components/crm/merchant-link-card";
import { canHaveMerchantLink } from "@/lib/merchant-link";
import { getMerchantLinkState } from "@/lib/merchant-link-server";
import { ReferralCard } from "@/components/reports/referral-card";
import { getReferrals } from "@/lib/referral-server";
import { formatDate } from "@/lib/site-extras";
import { getModules } from "@/lib/modules-server";
import { CLICK_KINDS, CLICK_LABELS, getAudience, trialReport, type Totals } from "@/lib/clicks";
import { buildTrialReport } from "@/lib/trial-report";
import { CRM_EVENT_KINDS, CRM_EVENT_LABELS, FACT_CATEGORIES, FACT_CATEGORY_LABELS, getCrm, LIMITS } from "@/lib/crm";
import { getBusiness, listBusinessTasks, type AgentTask } from "@/lib/businesses";
import { env, publicDemoUrl, sitePreviewUrl } from "@/lib/env";
import { normalizePhone } from "@/lib/hunter";
import { TRIAL_DAYS } from "@/lib/today";
import { buildSequence, currentStep, type Step, stepState, trialDay } from "@/lib/trial-sequence";
import { getSentSteps } from "@/lib/trial-sequence-server";
import { hibernationLabel, hibernationSince } from "@/lib/hibernation";
import { exClientRetentionText, siteDeletionInfo } from "@/lib/site-deletion";
import { adminDb } from "@/lib/supabase/admin";
import { TrialSequence } from "@/components/crm/trial-sequence";
import { notifyStatusText } from "@/lib/quote-notify";
import { initialChoice, parseGoogleReviews } from "@/lib/reviews-choice";
import { getQuoteNotifyEmail, listQuoteRequests } from "@/lib/quotes";
import { getPlan } from "@/lib/plan-server";
import { CommitmentForm } from "@/components/commitments/commitment-form";
import { CommitmentList } from "@/components/commitments/commitment-list";
import { BUSINESS_KINDS, quotaState } from "@/lib/commitments";
import { getCommitments } from "@/lib/commitments-server";
import { toRows } from "@/lib/commitments-view";
import { listBusinessMessages } from "@/lib/outreach";
import { CallSummaryCard } from "@/components/crm/call-summary-card";
import { ObjectionsCard } from "@/components/crm/objections-card";
import { extractDemoFacts, NO_FACTS, OBJECTION_STATUSES, objectionReplies } from "@/lib/objections";
import { EDITABLE_STATUSES, listEditTasks, listUploads, listVersions } from "@/lib/site-edits";
import { availableTransitions, STATUS_LABELS } from "@/lib/status";

export function generateMetadata(): Metadata {
  return { title: pageTitle("Commerce") };
}

const dateFr = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris" });

function ExportLink({ businessId }: { businessId: string }) {
  const link =
    "inline-flex h-8 items-center rounded-lg border bg-background px-3 text-xs font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
  return (
    // Téléchargements : <a> natifs (pas de navigation Next vers un fichier).
    <div className="flex flex-wrap gap-2">
      <a href={`/commerces/${businessId}/export`} download className={link}>
        Exporter les données du site
      </a>
      <a href={`/commerces/${businessId}/export-zip`} download className={link}>
        Exporter (.zip)
      </a>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-2 py-1.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children ?? "—"}</dd>
    </div>
  );
}

/** Lien cliquable seulement pour http(s) : jamais de `javascript:` issu de données scrapées. */
function safeHttpUrl(url: string | null): string | null {
  return url && /^https?:\/\//i.test(url) ? url : null;
}

function audienceLine(label: string, t: Totals): string {
  const clicks = CLICK_KINDS.filter((k) => t[k] > 0).map((k) => `${t[k]} ${CLICK_LABELS[k]}`);
  return `${label} : ${[`${t.visits} ${t.visits === 1 ? "visite" : "visites"}`, ...clicks].join(" · ")}`;
}

function taskCost(task: AgentTask): string | null {
  const usage = task.payload?.usage as { cost_usd?: number; apify_cost_usd?: number } | undefined;
  const cost = usage?.cost_usd ?? usage?.apify_cost_usd;
  return typeof cost === "number" ? `${cost.toFixed(4)} $` : null;
}

export default async function BusinessPage({ params, searchParams }: PageProps<"/commerces/[id]">) {
  const admin = await requireAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const { onglet, fresh } = await searchParams;

  const [business, tasks, messages, crm, planInfo, commitments] = await Promise.all([
    getBusiness(id),
    listBusinessTasks(id),
    listBusinessMessages(id),
    getCrm(id),
    getPlan(id),
    getCommitments(id),
  ]);
  if (!business) notFound();

  const [audience, trial] = await Promise.all([getAudience(id), business.status === "TRIAL" ? trialReport(id) : null]);
  const report = trial ? buildTrialReport({ businessName: business.name, since: trial.since, visits: trial.visits, calls: trial.calls, directions: trial.directions, bookings: trial.bookings, contacts: trial.contacts, quotes: trial.quotes }) : null;

  // Bilan mensuel (clients seulement) : erreur de lecture = message, jamais de chiffres devinés.
  const monthly =
    business.status === "ACTIVE" || business.status === "PAST_DUE"
      ? await getMonthlyReports(new Date(), id).then(
          (data) => ({ data: data.reports.find((r) => r.businessId === id) ?? null, period: data.period, label: data.monthLabel }),
          (e: unknown) => {
            console.error("[fiche] bilan mensuel :", e instanceof Error ? e.message : e);
            return null;
          },
        )
      : undefined;

  // Parrainage J+30 (clients ACTIVE) : erreur de lecture = message, jamais d'éligibilité devinée.
  const referral =
    business.status === "ACTIVE"
      ? await getReferrals(new Date(), id).then(
          (items) => items.find((r) => r.businessId === id) ?? undefined,
          (e: unknown) => {
            console.error("[fiche] parrainage :", e instanceof Error ? e.message : e);
            return null;
          },
        )
      : undefined;

  // Lien de gestion du commerçant : null = lecture impossible (jamais un faux « Aucun lien »).
  const merchantLink = canHaveMerchantLink(business.status) ? await getMerchantLinkState(business.slug) : undefined;

  // Séquence d'essai WhatsApp : textes proposés, jamais envoyés automatiquement.
  const sentSteps = trial && report ? await getSentSteps(id, trial.startedAt) : null;
  const sequenceNow = new Date();
  const sequence =
    trial && report && sentSteps
      ? buildSequence({
          brandName: env().BRAND_NAME,
          businessName: business.name,
          contactName: crm.contact?.contactName ?? null,
          siteUrl: business.customDomain ? `https://${business.customDomain}` : publicDemoUrl(business.slug),
          city: business.rawData?.city ?? null,
          oldSiteMobileScore: business.oldWebsiteUrl ? business.auditScore : null,
          report: report.text,
          trialStartIso: trial.startedAt,
          trialEndIso: new Date(Date.parse(trial.startedAt) + TRIAL_DAYS * 86_400_000).toISOString(),
          now: sequenceNow,
          sentSteps: Object.keys(sentSteps.sent) as Step[],
        })
      : null;
  const sleepingLabel = trial ? hibernationLabel(business.status, trial.startedAt, sequenceNow) : null;
  const sequenceCurrent = currentStep(trial ? trialDay(trial.startedAt, sequenceNow) : 0);

  // Suppression programmée des données du site (essai terminé ou ancien client) : lecture isolée, jamais bloquante.
  let deletionNotice: { text: string; overdue: boolean } | null = null;
  let retentionNotice: string | null = null;
  if (business.status === "TRIAL" || business.status === "CHURNED") {
    const { data: row } = await adminDb().from("businesses").select("status_changed_at").eq("id", id).maybeSingle();
    const changedAt = (row?.status_changed_at as string | null | undefined) ?? null;
    retentionNotice = exClientRetentionText(business.status, changedAt, sequenceNow);
    const info = business.hasSite ? siteDeletionInfo(business.status, changedAt, sequenceNow) : null;
    // Essai : seulement une fois le site en veille (minuit de Paris qui ouvre J+8, même règle que le site public).
    const trialOver = business.status !== "TRIAL" || hibernationSince(business.status, changedAt, sequenceNow) !== null;
    if (info && trialOver) {
      const after = business.status === "TRIAL" ? "la fin de l’essai" : "la fin du contrat";
      deletionNotice = {
        overdue: info.overdue,
        text: info.overdue
          ? "Suppression en attente (prochaine purge quotidienne)"
          : `Le site et ses données (textes, photos, demandes de devis, statistiques) seront supprimés le ${info.dueInWords} — 30 jours après ${after}`,
      };
    }
  }

  // Réponses aux objections : prospects seulement ; site_config illisible = aucun fait (jamais inventé).
  let objections: ReturnType<typeof objectionReplies> | null = null;
  if ((OBJECTION_STATUSES as readonly string[]).includes(business.status)) {
    const { data: siteRow, error: siteError } = await adminDb().from("businesses").select("site_config").eq("id", id).maybeSingle();
    const facts = siteError || !siteRow ? NO_FACTS : extractDemoFacts(siteRow.site_config);
    objections = objectionReplies({
      niche: business.niche,
      oldWebsiteUrl: business.oldWebsiteUrl,
      auditScore: business.auditScore,
      rating: business.rating,
      reviewCount: business.reviewCount,
      facts,
    });
  }

  const editable = EDITABLE_STATUSES.includes(business.status);
  const [edits, versions, uploads] = editable
    ? await Promise.all([listEditTasks(id), listVersions(id), listUploads(id)])
    : [null, null, []];

  const layoutInfo = editable && business.hasSite ? await getSiteLayout(id) : null;
  const sitePhotos = layoutInfo ? await getSitePhotos(id) : null;
  const modulesState = layoutInfo ? await getModules(layoutInfo.slug, admin.email) : null;
  const googleReviews = parseGoogleReviews(business.rawData);
  const reviewChoice = layoutInfo ? { google: googleReviews, ...initialChoice(googleReviews, layoutInfo.featuredReviews) } : null;
  const quoteData = layoutInfo ? await listQuoteRequests(id) : null;
  const quoteNotifyEmail = layoutInfo ? await getQuoteNotifyEmail(id) : null;
  const quoteViews: QuoteView[] = (quoteData?.items ?? []).map((q) => ({
    id: q.id,
    date: dateFr.format(new Date(q.createdAt)),
    name: q.name,
    phone: q.phone,
    email: q.email,
    service: q.service,
    message: q.message,
    status: q.status,
    notifyText: notifyStatusText({
      sentDate: q.notifiedAt ? dateFr.format(new Date(q.notifiedAt)) : null,
      hasAddress: quoteNotifyEmail !== null,
      businessStatus: business.status,
      status: q.status,
      attempts: q.notifyAttempts,
      createdAt: q.createdAt,
    }),
  }));
  // Même règle que la RPC submit_quote_request : essai, ou client Premium.
  const quoteSends =
    business.status === "TRIAL" || ((business.status === "ACTIVE" || business.status === "PAST_DUE") && planInfo.plan === "PREMIUM");

  const legal = business.rawData?.legal;
  const previewUrl = sitePreviewUrl(business.slug);

  const now = new Date();
  const journal: JournalView[] = crm.journal.map((e) => ({
    key: e.key,
    source: e.source,
    eventId: e.eventId,
    title: e.title,
    content: e.content,
    by: e.by,
    abs: dateFr.format(new Date(e.at)),
    rel: relativeTime(e.at, now),
  }));
  const toView = (f: (typeof crm.followUps)[number]): FollowUpView => ({
    id: f.id,
    note: f.note,
    abs: dateFr.format(new Date(f.dueAt)),
    rel: relativeTime(f.dueAt, now),
    overdue: f.doneAt === null && new Date(f.dueAt) < now,
    doneAbs: f.doneAt ? dateFr.format(new Date(f.doneAt)) : null,
  });
  const openFollowUps = crm.followUps.filter((f) => f.doneAt === null).sort((a, b) => a.dueAt.localeCompare(b.dueAt)).map(toView);
  const doneFollowUps = crm.followUps.filter((f) => f.doneAt !== null).sort((a, b) => b.doneAt!.localeCompare(a.doneAt!)).map(toView);
  const factGroups = FACT_CATEGORIES.map((c) => ({
    value: c,
    label: FACT_CATEGORY_LABELS[c],
    facts: crm.facts
      .filter((f) => f.category === c)
      .map((f) => ({ id: f.id, fact: f.fact, category: f.category, proposed: f.status === "PROPOSED", fromConcierge: f.source === "CONCIERGE" })),
  })).filter((g) => g.facts.length > 0);

  const crmOff = !crm.available;

  const overview = (
    <>
      {crmOff && (
        <p role="note" className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          Appliquez la migration 009 dans Supabase pour activer le CRM.
        </p>
      )}
      {deletionNotice && (
        <div role="status" className="space-y-2 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
          <p>{deletionNotice.text}</p>
          <ExportLink businessId={business.id} />
        </div>
      )}
      {retentionNotice && (
        <p role="note" className="rounded-lg border p-3 text-sm text-muted-foreground">
          {retentionNotice}
        </p>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Actions</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {business.siretStatus === "TO_VERIFY" && <SiretAlert businessId={business.id} siret={business.siret} />}
            {business.sellabilityScore !== null && (
              <p className="flex items-center gap-2 text-sm">
                <ScoreBadge score={business.sellabilityScore} />
                <span className="text-muted-foreground">Score de vendabilité (seuil 70)</span>
              </p>
            )}
            <StatusActions businessId={business.id} transitions={availableTransitions(business.status)} />
            {(business.status === "SCRAPED" || business.status === "GENERATED") && (
              <GenerateButton businessId={business.id} hasSite={business.hasSite} score={business.sellabilityScore} />
            )}
            <PlanSelect businessId={business.id} initial={planInfo.plan} available={planInfo.available} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Engagements</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {commitments === null ? (
            <p role="status" className="text-sm text-muted-foreground">
              Backend injoignable : délais indisponibles.
            </p>
          ) : (
            <>
              {(business.status === "ACTIVE" || business.status === "PAST_DUE") &&
                (() => {
                  const quota = quotaState(commitments);
                  if (!quota.shown) return null;
                  return (
                    <p role="status" className={`text-sm ${quota.exceeded ? "font-medium text-destructive" : "text-muted-foreground"}`}>
                      Modifications ce mois : {quota.count}/1
                      {quota.exceeded && " — quota de la formule Essentiel dépassé (1 modification par mois incluse)"}
                    </p>
                  );
                })()}
              <CommitmentList
                rows={toRows(commitments.items, new Date(), false)}
                emptyText="Aucune demande en cours ni traitée ces 30 derniers jours."
              />
            </>
          )}
          <CommitmentForm businessId={business.id} kinds={BUSINESS_KINDS} triggerLabel="Nouvelle demande" />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Audience</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>{audienceLine("7 jours", audience.d7)}</p>
          <p>{audienceLine("30 jours", audience.d30)}</p>
          {audience.missing && (
            <p role="status" className="text-muted-foreground">
              Compteur de clics indisponible (migration 014 non appliquée).
            </p>
          )}
        </CardContent>
      </Card>

      {monthly === null && (
        <p role="status" className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
          Bilan mensuel indisponible pour le moment.
        </p>
      )}
      {monthly?.data && (
        <MonthlyReportCard
          businessId={business.id}
          month={monthly.period.month}
          monthLabel={monthly.label}
          text={monthly.data.text}
          weak={monthly.data.weak}
          sentAt={monthly.data.sentAt}
        />
      )}

      {referral === null && (
        <p role="status" className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
          Parrainage indisponible pour le moment.
        </p>
      )}
      {referral?.visible && <ReferralCard businessId={business.id} text={referral.text} sentAt={referral.sentAt} statsFailed={referral.statsFailed} />}
      {referral && !referral.visible && (
        <p className="text-xs text-muted-foreground">Parrainage proposé à partir du {formatDate(referral.availableOn)}.</p>
      )}

      {business.status === "TRIAL" && (
        <Card>
          <CardHeader>
            <CardTitle>Bilan d&apos;essai</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {sleepingLabel && (
              <p role="status" className="font-medium text-amber-700 dark:text-amber-400">
                {sleepingLabel}
              </p>
            )}
            {report ? (
              <>
                <p className="rounded-lg border bg-muted/40 p-3">{report.text}</p>
                {report.weak && (
                  <p role="status" className="text-amber-700 dark:text-amber-400">
                    Chiffres trop faibles pour un bilan convaincant (moins de 5 visites).
                  </p>
                )}
                <CopyButton text={report.text} />
              </>
            ) : (
              <p className="text-muted-foreground">Date de début d&apos;essai introuvable.</p>
            )}
          </CardContent>
        </Card>
      )}

      {sequence && sentSteps && (
        <Card>
          <CardHeader>
            <CardTitle>Séquence d&apos;essai</CardTitle>
          </CardHeader>
          <CardContent>
            <TrialSequence
              businessId={business.id}
              phone={business.phone ? normalizePhone(business.phone) : null}
              trackingAvailable={sentSteps.available}
              steps={sequence.map((st) => ({
                step: st.step,
                day: st.day,
                title: st.title,
                text: st.text,
                state: stepState(st, sequenceCurrent),
                sentAbs: sentSteps.sent[st.step] ? dateFr.format(new Date(sentSteps.sent[st.step]!)) : null,
                missingPaymentLink: st.missingPaymentLink === true,
              }))}
            />
          </CardContent>
        </Card>
      )}

      {objections && <ObjectionsCard businessId={business.id} replies={objections} followUpsAvailable={!crmOff} />}

      <Card>
        <CardHeader>
          <CardTitle>Contact</CardTitle>
        </CardHeader>
        <CardContent>
          {crmOff ? (
            <p className="text-sm text-muted-foreground">Indisponible tant que la migration 009 n&apos;est pas appliquée.</p>
          ) : (
            <ContactCard
              businessId={business.id}
              initial={crm.contact}
              limits={{ contactName: LIMITS.contactName, bestTime: LIMITS.bestTime, tags: LIMITS.tags, tag: LIMITS.tag }}
            />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Informations</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="divide-y">
            <Field label="Métier">{business.niche}</Field>
            <Field label="Provenance">{leadSourceLabel(business.leadSource)}</Field>
            <Field label="Adresse">{business.address}</Field>
            <Field label="Téléphone">
              {business.phone && (
                <a href={`tel:${business.phone}`} className="underline-offset-4 hover:underline">
                  {formatPhone(business.phone)}
                </a>
              )}
            </Field>
            <Field label="Note Google">
              {business.rating !== null ? `★ ${business.rating} (${business.reviewCount ?? 0} avis)` : null}
            </Field>
            <Field label="Site actuel">
              {safeHttpUrl(business.oldWebsiteUrl) ? (
                <a href={safeHttpUrl(business.oldWebsiteUrl)!} target="_blank" rel="noreferrer" className="underline">
                  {business.oldWebsiteUrl}
                </a>
              ) : (
                business.oldWebsiteUrl
              )}
            </Field>
            <Field label="Raison sociale">{legal?.company_name}</Field>
            <Field label="SIRET">{business.siret}</Field>
            <Field label="Dirigeant">{legal?.director}</Field>
            <Field label="Siège">{legal?.head_office_address}</Field>
            <Field label="Mis à jour">{dateFr.format(new Date(business.updatedAt))}</Field>
          </dl>
        </CardContent>
      </Card>

    </>
  );

  const journalTab = (
    <>
      {business.status !== "DISCARDED" && (
        <CallSummaryCard
          businessId={business.id}
          categories={FACT_CATEGORIES.map((c) => ({ value: c, label: FACT_CATEGORY_LABELS[c] }))}
          limits={{ event: LIMITS.event, fact: LIMITS.fact, followUp: LIMITS.followUp }}
        />
      )}
      <Card>
        <CardHeader>
          <CardTitle>Ajouter une note</CardTitle>
        </CardHeader>
        <CardContent>
          <JournalForm
            businessId={business.id}
            kinds={CRM_EVENT_KINDS.map((k) => ({ value: k, label: CRM_EVENT_LABELS[k] }))}
            limit={LIMITS.event}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Journal</CardTitle>
        </CardHeader>
        <CardContent>
          <JournalList businessId={business.id} entries={journal} />
        </CardContent>
      </Card>
    </>
  );

  const followUpsTab = (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Nouvelle relance</CardTitle>
        </CardHeader>
        <CardContent>
          <FollowUpForm businessId={business.id} limit={LIMITS.followUp} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Relances</CardTitle>
        </CardHeader>
        <CardContent>
          <FollowUpList businessId={business.id} open={openFollowUps} done={doneFollowUps} />
        </CardContent>
      </Card>
    </>
  );

  const memoryTab = (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Mémoire client</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">Le Concierge lit ces faits avant chaque modification du site.</p>
          <FactForm
            businessId={business.id}
            categories={FACT_CATEGORIES.map((c) => ({ value: c, label: FACT_CATEGORY_LABELS[c] }))}
            limit={LIMITS.fact}
          />
          <div className="border-t pt-4">
            <FactList businessId={business.id} groups={factGroups} />
          </div>
        </CardContent>
      </Card>
    </>
  );

  const hasCards = (editable && edits !== null) || layoutInfo !== null;
  const siteTab = (
    <div className="space-y-4">
      {merchantLink !== undefined && <MerchantLinkCard businessId={business.id} state={merchantLink} />}
      {(business.status === "TRIAL" || business.status === "ACTIVE" || business.status === "PAST_DUE") && (
        <DomainCard businessId={business.id} slug={business.slug} customDomain={business.customDomain} confirmedAt={business.customDomainConfirmedAt} fresh={fresh === "1"} />
      )}

      {/* Zone partagée : un seul aperçu à gauche (sticky sur grand écran), tous les réglages du rendu à droite. */}
      <div className={hasCards ? "space-y-4 lg:grid lg:grid-cols-[auto_minmax(0,1fr)] lg:items-start lg:gap-6 lg:space-y-0" : "space-y-4"}>
        <div className="lg:sticky lg:top-4 lg:self-start">
          <PreviewPane
            baseUrl={previewUrl}
            // Statut et formule changent aussi le rendu (badge, démo retirée) : ils font partie de la révision.
            rev={`${layoutInfo?.previewRev ?? "x"}-${business.status}-${planInfo.plan ?? "ESSENTIEL"}`}
            businessName={business.name}
            visible={business.hasSite && business.status !== "DISCARDED"}
            emptyMessage={business.hasSite ? "Site masqué (prospect écarté)." : "Pas encore de site généré."}
          />
        </div>
        {hasCards && (
        <div className="min-w-0 space-y-4">
        {editable && edits && (
          <Card>
            <CardHeader>
              <CardTitle>Modifier le site</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              <EditPanel
                businessId={business.id}
                siteUrl={previewUrl}
                proposals={edits.pending}
                history={edits.history.map((h) => ({ ...h, date: dateFr.format(new Date(h.createdAt)) }))}
              />
              <section className="space-y-2 border-t pt-4">
                <h3 className="text-sm font-medium">Photos</h3>
                <PhotoUploader businessId={business.id} photos={uploads} />
                {sitePhotos && (
                  <div className="space-y-2 border-t pt-4">
                    <h4 className="text-sm font-medium">Cadrage</h4>
                    <FocalEditor
                      businessId={business.id}
                      photos={sitePhotos.photos}
                      initial={sitePhotos.focalPoints}
                    />
                  </div>
                )}
              </section>
              <section className="space-y-2 border-t pt-4">
                <h3 className="text-sm font-medium">Versions</h3>
                {versions === null ? (
                  <p className="text-sm text-muted-foreground">Historique indisponible : migration 007 à appliquer.</p>
                ) : (
                  <VersionsList
                    businessId={business.id}
                    versions={versions.map((v) => ({
                      id: v.id,
                      source: v.source,
                      note: v.note,
                      date: dateFr.format(new Date(v.createdAt)),
                    }))}
                  />
                )}
              </section>
              {business.hasSite && (
                <section className="space-y-2 border-t pt-4">
                  <h3 className="text-sm font-medium">Export</h3>
                  <p className="text-xs text-muted-foreground">Fichier JSON : contenu du site, adresses des photos, demandes de devis.</p>
                  <ExportLink businessId={business.id} />
                </section>
              )}
            </CardContent>
          </Card>
        )}

        {layoutInfo && (
          <Card>
            <CardHeader>
              <CardTitle>Modules</CardTitle>
            </CardHeader>
            <CardContent>
              <ModulesCard
                businessId={business.id}
                state={modulesState ?? { ok: false, message: "Site non disponible." }}
                editors={{
                  flash_banner: (
                    <FlashBannerCard
                      key={`banner-${layoutInfo.rev}`}
                      businessId={business.id}
                      initial={layoutInfo.flashBanner}
                      today={parisToday()}
                      isV2={layoutInfo.layout !== null}
                    />
                  ),
                  faq: <FaqCard key={`faq-${layoutInfo.rev}`} businessId={business.id} initial={layoutInfo.faq} isV2={layoutInfo.layout !== null} />,
                  quote_request: quoteData ? (
                    <QuoteCard
                      key={`quote-${layoutInfo.rev}`}
                      embedded
                      businessId={business.id}
                      isV2={layoutInfo.layout !== null}
                      enabled={layoutInfo.quote.enabled}
                      services={layoutInfo.quote.services}
                      sends={quoteSends}
                      available={quoteData.available}
                      quotes={quoteViews}
                      notifyEmail={quoteNotifyEmail}
                    />
                  ) : undefined,
                }}
              />
            </CardContent>
          </Card>
        )}

        {layoutInfo && (
          <Card>
            <CardHeader>
              <CardTitle>Mise en page</CardTitle>
            </CardHeader>
            <CardContent>
              <p role="status" className="mb-3 text-xs text-muted-foreground">
                {layoutInfo.hoursIssue === null
                  ? "Pastille Ouvert/Fermé : OK"
                  : `Pastille masquée : ligne « ${layoutInfo.hoursIssue} » non comprise`}
              </p>
              <LayoutEditor
                key={`layout-${layoutInfo.rev}`}
                businessId={business.id}
                initial={layoutInfo.layout}
                facts={layoutInfo.facts}
              />
            </CardContent>
          </Card>
        )}

        {layoutInfo && reviewChoice && (
          <Card>
            <CardHeader>
              <CardTitle>Avis affichés</CardTitle>
            </CardHeader>
            <CardContent>
              <ReviewsCard
                key={`reviews-${layoutInfo.rev}`}
                businessId={business.id}
                reviews={reviewChoice.google}
                initialIds={reviewChoice.ids}
                missing={reviewChoice.missing}
              />
            </CardContent>
          </Card>
        )}
        </div>
        )}
      </div>

      <div className="space-y-4">
        {layoutInfo && layoutInfo.redirects.length > 0 && (
          <Card>
            <CardContent>
              <details>
                <summary className="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  Redirections de l&apos;ancien site ({layoutInfo.redirects.length})
                </summary>
                <ul className="mt-3 space-y-1.5 text-sm">
                  {layoutInfo.redirects.map((row) => (
                    <li key={row.from} className="flex flex-wrap items-baseline gap-x-2 break-all">
                      <code className="text-xs">{row.from}</code>
                      <span aria-hidden="true">→</span>
                      <span className="sr-only">redirigé vers</span>
                      <span>{row.label}</span>
                    </li>
                  ))}
                </ul>
              </details>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Messages</CardTitle>
          </CardHeader>
          <CardContent>
            <BusinessMessages
              businessId={business.id}
              messages={messages.map((m) => ({ ...m, date: dateFr.format(new Date(m.createdAt)) }))}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Historique des agents</CardTitle>
          </CardHeader>
          <CardContent>
            {tasks.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aucune action enregistrée.</p>
            ) : (
              <ul className="divide-y text-sm">
                {tasks.map((task) => (
                  <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      <span className="font-medium">{task.agentName}</span> · {task.actionType}{" "}
                      <Badge variant="outline" className="ml-1">
                        {task.status}
                      </Badge>
                    </span>
                    <span className="text-muted-foreground">
                      {taskCost(task) && <span className="mr-3">{taskCost(task)}</span>}
                      {dateFr.format(new Date(task.createdAt))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );

  const tabs: TabDef[] = [
    { id: "apercu", label: "Aperçu", content: overview },
    { id: "journal", label: "Journal", disabled: crmOff, content: journalTab },
    { id: "relances", label: `Relances${openFollowUps.length ? ` (${openFollowUps.length})` : ""}`, disabled: crmOff, content: followUpsTab },
    { id: "memoire", label: "Mémoire", disabled: crmOff, content: memoryTab },
    { id: "site", label: "Site", content: siteTab },
    {
      id: "avant-apres",
      label: "Avant / après",
      disabled: !business.hasSite || business.status === "DISCARDED",
      content: (
        <ComparePanel
          slug={business.slug}
          businessName={business.name}
          previewUrl={previewUrl}
          previewRev={`${layoutInfo?.previewRev ?? "x"}-${business.status}-${planInfo.plan ?? "ESSENTIEL"}`}
          hasOldSite={Boolean(business.oldWebsiteUrl)}
          huntScore={business.auditScore}
        />
      ),
    },
  ];

  return (
    <main className="mx-auto max-w-7xl space-y-4 p-4">
      <Link href="/commerces" className="text-sm text-muted-foreground hover:underline">
        ← Commerces
      </Link>

      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{business.name}</h1>
        <Badge>{STATUS_LABELS[business.status]}</Badge>
        <AuditBadge business={business} />
        {leadSourceLabel(business.leadSource) && <span className="text-sm text-muted-foreground">{leadSourceLabel(business.leadSource)}</span>}
      </div>

      <Tabs tabs={tabs} initial={typeof onglet === "string" ? onglet : "apercu"} label="Sections de la fiche" />
    </main>
  );
}
