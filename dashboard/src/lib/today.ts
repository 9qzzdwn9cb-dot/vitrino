import "server-only";

import { callApi, listJobs } from "@/lib/api";
import { CONTACT_KINDS } from "@/lib/crm";
import { normalizePhone } from "@/lib/hunter";
import { emptyDigestTable, type DncDigestTable } from "@/lib/dnc";
import { loadDncDigests } from "@/lib/dnc-server";
import { buildRadar, optOutMatcher, type OptOutRow, type RadarBusiness, type RadarClickDay, type RadarItem, type RadarVisitDay } from "@/lib/radar";
import { getEnergy, type Energy } from "@/lib/game";
import { OPT_OUT_RE } from "@/lib/opt-out";
import { countNewContactRequests } from "@/lib/contact-requests";
import { getNewQuotesSummary, type NewQuotesSummary } from "@/lib/quotes";
import { isSendingWindow } from "@/lib/sending-window";
import { hibernationSince } from "@/lib/hibernation";
import { siteDeletionActionDetail, siteDeletionInfo } from "@/lib/site-deletion";
import { dateInWords } from "@/lib/trial-report";
import { isMissingSequenceColumn } from "@/lib/trial-sequence-server";
import { currentStep, isStep, STEP_DAY, STEPS, trialDay, type Step } from "@/lib/trial-sequence";
import { PIPELINE_COLUMNS, STATUS_LABELS, type Status } from "@/lib/status";
import { adminDb } from "@/lib/supabase/admin";

/**
 * Données de la page « Aujourd'hui ». Tout est dérivé des vraies tables :
 * businesses (status_changed_at), messages, agent_tasks, site_visits (migration 008), agent_jobs (via l'API).
 * La « journée » est celle de Paris.
 */

const DAY_MS = 86_400_000;
export const TRIAL_DAYS = 7;
const TRIAL_WARNING_DAYS = 2;
export const FUNNEL_DAYS = 30;

const PARIS_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" });
const parisDay = (d: Date) => PARIS_DAY.format(d);

/** Fin de la journée de Paris (23:59:59.999) contenant `now`. */
function parisEndOfDay(now: Date): Date {
  const today = parisDay(now);
  // Avance par pas d'1 h jusqu'au changement de jour parisien (gère l'heure d'été sans bibliothèque).
  let t = now.getTime();
  while (parisDay(new Date(t + 3_600_000)) === today) t += 3_600_000;
  while (parisDay(new Date(t + 60_000)) === today) t += 60_000;
  return new Date(t + 59_999);
}

export { isSendingWindow };

export type ActionKind =
  | "REPLY" // un commerçant a répondu, pas encore de retour de notre part
  | "TRIAL_OVER" // essai terminé : passer en client ou relancer
  | "TRIAL_ENDING" // essai qui se termine dans ≤ 2 jours
  | "EDIT_TO_REVIEW" // proposition de modification de site à valider
  | "DRAFT_TO_REVIEW" // brouillon de SMS à relire
  | "SMS_TO_SEND" // SMS validé, à envoyer depuis le téléphone
  | "FOLLOW_UP_LATE" // relance datée en retard
  | "FOLLOW_UP" // relance prévue aujourd'hui
  | "SITE_DELETION_SOON" // données du site bientôt supprimées (essai ou ancien client) : exporter ou récupérer
  | "OBLIGATION" // échéance administrative (URSSAF, CFE, TVA, domaine…) : voir /obligations
  | "COMMITMENT" // délai promis à un client ou obligation RGPD en cours (voir fiche ou /obligations)
  | "COMMITMENT_LATE" // délai promis dépassé
  | "MONTHLY_REPORT" // bilans mensuels des clics à envoyer aux clients (priorité basse)
  | "REFERRAL" // demandes de parrainage J+30 à envoyer aux clients (priorité basse, après les bilans)
  | "TRIAL_MESSAGE"; // extrait WhatsApp de la séquence d'essai à envoyer

/** Ordre d'affichage (plus urgent d'abord). */
export const ACTION_PRIORITY: Record<ActionKind, number> = {
  REPLY: 0,
  FOLLOW_UP_LATE: 1,
  TRIAL_OVER: 3,
  FOLLOW_UP: 4,
  TRIAL_ENDING: 5,
  EDIT_TO_REVIEW: 6,
  TRIAL_MESSAGE: 5.5,
  SMS_TO_SEND: 7,
  DRAFT_TO_REVIEW: 8,
  SITE_DELETION_SOON: 6.5,
  OBLIGATION: 2,
  COMMITMENT_LATE: 0.5,
  COMMITMENT: 1.5,
  MONTHLY_REPORT: 9,
  REFERRAL: 9.5,
};

export type TodayAction = {
  kind: ActionKind;
  key: string;
  businessId: string | null;
  businessName: string | null;
  /** Lien interne du QG où agir. */
  href: string;
  /** ISO : moment de l'événement (réponse, visite, fin d'essai…). */
  at: string;
  /** Précision chiffrée selon le type (jours restants, nombre de visites…). */
  detail: string | null;
  /** Liens supplémentaires (une ligne par fiche) : bilans mensuels à envoyer. */
  links?: { label: string; href: string }[];
};

/** rateFromPrevious = count / effectif de l'étape de référence (baseLabel), toujours ≤ 100 %. */
export type FunnelStep = { key: string; label: string; count: number; rateFromPrevious: number | null; baseLabel: string | null; baseCount: number | null };

export type DemoVisits = {
  businessId: string;
  name: string;
  slug: string;
  status: Status;
  visits7d: number;
  visits30d: number;
  lastAt: string;
  /** Visite après le premier SMS envoyé (le commerçant a sans doute ouvert le lien). */
  afterSms: boolean;
};

/** Prochaine étape du pipeline (« il faut faire avancer X commerces »). */
export type NextStep = { key: string; count: number; label: string; hint: string; href: string; cta: string };

/** Incident technique récent, non résolu (aucune mission du même type réussie depuis). */
export type Incident = { id: string; kind: string; at: string; error: string | null };

/** Contrôle de configuration (GET /config/check). `null` : rien à signaler ou backend injoignable/ancien. */
export type ConfigNotice = { items: string[]; siteUnreachable: boolean };

async function getConfigNotice(): Promise<ConfigNotice | null> {
  try {
    const r = await callApi<{ backend?: string[]; site?: string[] | null; siteReachable?: boolean }>("/config/check", { timeoutMs: 3_000 });
    const items = [...(r.backend ?? []).map((i) => `Serveur : ${i}`), ...(r.site ?? []).map((i) => `Site : ${i}`)];
    const siteUnreachable = r.siteReachable === false;
    return items.length > 0 || siteUnreachable ? { items, siteUnreachable } : null;
  } catch {
    return null;
  }
}

export type TodayData = {
  configNotice: ConfigNotice | null;
  actions: TodayAction[];
  /** Prospects chauds et essais à surveiller (lib/radar.ts). */
  radar: RadarItem[];
  nextSteps: NextStep[];
  sendingWindow: boolean;
  stats: { energy: Energy | null; visits7d: number; trials: number; clients: number; reserve: number };
  week: { sitesGenerated: number; smsSent: number; replies: number; visits: number };
  pipeline: { status: Status; label: string; count: number }[];
  incidents: Incident[];
  /** Demandes de devis non traitées (table quote_requests). */
  newQuotes: NewQuotesSummary;
  /** Messages de contact de l'agence non traités (table contact_requests). */
  newContactRequests: number;
  funnel: FunnelStep[];
  demos: DemoVisits[];
  /** false si la migration 008 n'est pas appliquée (site_visits / status_changed_at absents). */
  visitsAvailable: boolean;
  jobsAvailable: boolean;
};

type BusinessRow = { id: string; slug: string; name: string; status: Status; created_at: string; status_changed_at?: string | null; niche?: string | null; phone?: string | null; city?: string | null; siret?: string | null; place_id?: string | null };
type MessageRow = { business_id: string; direction: "INBOUND" | "OUTBOUND"; channel: string; content: string; created_at: string };
type Page = { data: unknown[] | null; error: { message: string } | null };

const dncTableMissing = (message: string) => /does not exist|could not find the table/i.test(message);

/** PostgREST renvoie au plus 1000 lignes par requête : lit toutes les pages (plafond de sécurité 50 000). */
async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<Page>): Promise<{ data: T[]; error: { message: string } | null }> {
  const size = 1000;
  const rows: T[] = [];
  for (let from = 0; from < 50_000; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) return { data: rows, error };
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < size) break;
  }
  return { data: rows, error: null };
}

const REPLY_DAYS = 7; // une réponse non suivie disparaît après 7 j (le journal du CRM, étape 10, permettra de la clore)
type TaskRow = { id: string; business_id: string | null; action_type: string; status: string; created_at: string };
type VisitRow = { business_id: string; day: string; visits: number; last_at: string };

export async function getToday(now = new Date()): Promise<TodayData> {
  const db = adminDb();
  const since30 = new Date(now.getTime() - FUNNEL_DAYS * DAY_MS);
  const day30 = parisDay(since30);
  const day7 = parisDay(new Date(now.getTime() - 6 * DAY_MS)); // 7 jours, aujourd'hui inclus

  const since7 = new Date(now.getTime() - 7 * DAY_MS);
  const [businessesRes, messagesRes, tasksRes, visitsRes, generatedRes, energy, jobs, versionsRes] = await Promise.all([
    fetchAll<BusinessRow>((a, z) => db.from("businesses").select("id, slug, name, status, created_at, status_changed_at, niche, phone, siret, city:raw_data->>city, place_id:raw_data->>google_place_id").order("id").range(a, z)),
    fetchAll<MessageRow>((a, z) =>
      db.from("messages").select("business_id, direction, channel, content, created_at").order("created_at", { ascending: true }).order("id").range(a, z),
    ),
    fetchAll<TaskRow>((a, z) =>
      db
        .from("agent_tasks")
        .select("id, business_id, action_type, status, created_at")
        .in("action_type", ["SEND_MESSAGE", "EDIT_SITE"])
        .in("status", ["PENDING_APPROVAL", "APPROVED", "EXECUTED"])
        .order("id")
        .range(a, z),
    ),
    fetchAll<VisitRow>((a, z) => db.from("site_visits").select("business_id, day, visits, last_at").gte("day", day30).order("business_id").order("day").range(a, z)),
    fetchAll<{ id: string }>((a, z) =>
      db.from("businesses").select("id").not("site_config", "is", null).gte("created_at", since30.toISOString()).order("id").range(a, z),
    ),
    getEnergy(),
    listJobs(50).then(
      (j) => j,
      () => null,
    ),
    db
      .from("site_config_versions")
      .select("id", { count: "exact", head: true })
      .eq("source", "COPYWRITER")
      .gte("created_at", since7.toISOString()),
  ]);
  // CRM (migration 009) : relances ouvertes et derniers contacts manuels ; absent = ignoré.
  const endOfToday = parisEndOfDay(now);
  const [followRes, contactRes, purgeable, newQuotes, newContactRequests, configNotice] = await Promise.all([
    db.from("follow_ups").select("id, business_id, due_at, note").is("done_at", null).lte("due_at", endOfToday.toISOString()).order("due_at").limit(500),
    db.from("crm_events").select("business_id, occurred_at").in("kind", CONTACT_KINDS).gte("occurred_at", since30.toISOString()).order("occurred_at", { ascending: false }).limit(5000),
    callApi<{ count: number; expiredQuotes?: number }>("/rgpd/purgeable", { timeoutMs: 3_000 }).then(
      (r) => ({ count: r.count, expiredQuotes: r.expiredQuotes ?? 0 }),
      () => ({ count: 0, expiredQuotes: 0 }),
    ),
    getNewQuotesSummary(),
    countNewContactRequests(),
    getConfigNotice(),
  ]);
  const lastContact = new Map<string, string>();
  for (const e of (contactRes.data ?? []) as { business_id: string; occurred_at: string }[]) {
    if (!lastContact.has(e.business_id)) lastContact.set(e.business_id, e.occurred_at);
  }

  // Sans migration 008, status_changed_at n'existe pas : on relit sans cette colonne.
  let businesses = businessesRes.data;
  if (businessesRes.error) {
    console.error("[today] businesses :", businessesRes.error.message);
    const fallback = await fetchAll<BusinessRow>((a, z) => db.from("businesses").select("id, slug, name, status, created_at").order("id").range(a, z));
    if (fallback.error) throw new Error("Lecture des commerces impossible.");
    businesses = fallback.data;
  }
  for (const [name, res] of [["messages", messagesRes], ["agent_tasks", tasksRes], ["site_visits", visitsRes], ["generated", generatedRes], ["versions", versionsRes]] as const) {
    if (res.error) console.error(`[today] ${name} :`, res.error.message);
  }
  const visitsAvailable = !visitsRes.error && !businessesRes.error;
  const messages = messagesRes.data;
  const tasks = tasksRes.data;
  const visits = visitsAvailable ? visitsRes.data : [];
  const byId = new Map(businesses.map((b) => [b.id, b]));
  const nameOf = (id: string | null) => (id ? (byId.get(id)?.name ?? null) : null);

  // Messages par commerce : premier envoi, dernier message, réponses.
  const firstSent = new Map<string, string>();
  const last = new Map<string, MessageRow>();
  const replied = new Set<string>();
  for (const m of messages) {
    // « Premier SMS » : les extraits WhatsApp de la séquence d'essai n'en sont pas.
    if (m.direction === "OUTBOUND" && m.channel === "SMS" && !firstSent.has(m.business_id)) firstSent.set(m.business_id, m.created_at);
    if (m.direction === "INBOUND") replied.add(m.business_id);
    last.set(m.business_id, m); // trié par date croissante : le dernier écrase
  }

  // Visites agrégées par commerce.
  const visitAgg = new Map<string, { v7: number; v30: number; lastAt: string }>();
  for (const v of visits) {
    const a = visitAgg.get(v.business_id) ?? { v7: 0, v30: 0, lastAt: v.last_at };
    a.v30 += v.visits;
    if (v.day >= day7) a.v7 += v.visits;
    if (v.last_at > a.lastAt) a.lastAt = v.last_at;
    visitAgg.set(v.business_id, a);
  }

  const actions: TodayAction[] = [];
  const closed = new Set<Status>(["DISCARDED", "CHURNED"]);

  // 1. Réponses de commerçants restées sans retour (dernier message = entrant, < 7 j).
  //    Une opposition (STOP…) n'est JAMAIS présentée comme « à recontacter » (CLAUDE.md §7).
  const optedOut = new Set(messages.filter((m) => m.direction === "INBOUND" && OPT_OUT_RE.test(m.content)).map((m) => m.business_id));
  const replySince = now.getTime() - REPLY_DAYS * DAY_MS;
  for (const [businessId, m] of last) {
    const b = byId.get(businessId);
    if (!b || closed.has(b.status) || m.direction !== "INBOUND" || optedOut.has(businessId)) continue;
    if (new Date(m.created_at).getTime() < replySince) continue;
    if (Date.parse(lastContact.get(businessId) ?? "") > Date.parse(m.created_at)) continue; // rappelé / recontacté depuis (journal CRM)
    actions.push({ kind: "REPLY", key: `reply-${businessId}`, businessId, businessName: b.name, href: `/commerces/${businessId}`, at: m.created_at, detail: null });
  }

  // 3. Essais gratuits : terminés ou se terminant bientôt.
  for (const b of businesses) {
    if (b.status !== "TRIAL" || !b.status_changed_at) continue;
    const end = new Date(b.status_changed_at).getTime() + TRIAL_DAYS * DAY_MS;
    const daysLeft = Math.ceil((end - now.getTime()) / DAY_MS);
    if (daysLeft > TRIAL_WARNING_DAYS) continue;
    const over = daysLeft <= 0;
    const sleepingSince = hibernationSince(b.status, b.status_changed_at, now);
    actions.push({
      kind: over ? "TRIAL_OVER" : "TRIAL_ENDING",
      key: `trial-${b.id}`,
      businessId: b.id,
      businessName: b.name,
      href: `/commerces/${b.id}`,
      at: new Date(end).toISOString(),
      detail: over
        ? [daysLeft === 0 ? "terminé aujourd'hui" : `terminé depuis ${-daysLeft} j`, sleepingSince ? `site en veille depuis le ${dateInWords(sleepingSince)}` : null].filter(Boolean).join(", ")
        : `${daysLeft} j restant${daysLeft > 1 ? "s" : ""}`,
    });
  }

  // 3 quater. Suppression programmée des données du site (essai / ancien client) : échéance dans ≤ 3 jours ou dépassée.
  //           Requête dédiée (pas de chargement des site_config) ; erreur de lecture : aucune action, la page continue.
  const deletionCandidates = businesses.filter((b) => (b.status === "TRIAL" || b.status === "CHURNED") && b.status_changed_at);
  if (deletionCandidates.length > 0) {
    const withSite = await fetchAll<{ id: string }>((a, z) =>
      db.from("businesses").select("id").in("status", ["TRIAL", "CHURNED"]).not("site_config", "is", null).not("site_config->hero", "is", null).order("id").range(a, z),
    );
    if (withSite.error) {
      console.error("[today] suppression des sites :", withSite.error.message);
    } else {
      const hasSite = new Set(withSite.data.map((r) => r.id));
      for (const b of deletionCandidates) {
        if (!hasSite.has(b.id)) continue;
        const info = siteDeletionInfo(b.status, b.status_changed_at, now);
        const detail = info ? siteDeletionActionDetail(info) : null;
        if (!info || !detail) continue;
        actions.push({ kind: "SITE_DELETION_SOON", key: `site-deletion-${b.id}`, businessId: b.id, businessName: b.name, href: `/commerces/${b.id}`, at: info.due.toISOString(), detail });
      }
    }
  }

  // 3 ter. Séquence d'essai WhatsApp (migration 016) : étape du jour ou en retard non marquée envoyée.
  //        Colonne illisible : aucune action (pas de faux positifs), la page continue de s'afficher.
  const activeTrials = businesses.filter((b) => b.status === "TRIAL" && b.status_changed_at && !optedOut.has(b.id));
  if (activeTrials.length > 0) {
    const stepsRes = await fetchAll<{ business_id: string; sequence_step: string | null; created_at: string }>((a, z) =>
      db
        .from("messages")
        .select("business_id, sequence_step, created_at")
        .eq("direction", "OUTBOUND")
        .not("sequence_step", "is", null)
        .order("business_id")
        .order("created_at")
        .order("id")
        .range(a, z),
    );
    if (stepsRes.error) {
      if (!isMissingSequenceColumn(stepsRes.error)) console.error("[today] séquence d'essai :", stepsRes.error.message);
    } else {
      const trialStart = new Map(activeTrials.map((b) => [b.id, Date.parse(b.status_changed_at!)]));
      const sentBy = new Map<string, Set<Step>>();
      for (const r of stepsRes.data) {
        const start = trialStart.get(r.business_id);
        // Seules comptent les étapes de l'essai en cours (un ancien essai ne masque pas le nouveau).
        if (start === undefined || Date.parse(r.created_at) < start || !isStep(r.sequence_step)) continue;
        sentBy.set(r.business_id, (sentBy.get(r.business_id) ?? new Set()).add(r.sequence_step));
      }
      for (const b of activeTrials) {
        const day = trialDay(b.status_changed_at!, now);
        if (day > TRIAL_DAYS) continue; // essai terminé : l'action « Essai terminé » prend le relais
        const sent = sentBy.get(b.id) ?? new Set<Step>();
        const current = currentStep(day);
        const missing = STEPS.filter((st) => STEP_DAY[st] <= day && !sent.has(st));
        if (missing.length === 0) continue;
        const late = missing.filter((st) => st !== current);
        const detail = sent.has(current) ? `${late.join(", ")} en retard` : late.length > 0 ? `${current} du jour · ${late.join(", ")} en retard` : `${current} du jour`;
        actions.push({
          kind: "TRIAL_MESSAGE",
          key: `trial-msg-${b.id}`,
          businessId: b.id,
          businessName: b.name,
          href: `/commerces/${b.id}?onglet=apercu`,
          at: new Date(Math.min(now.getTime(), Date.parse(b.status_changed_at!) + STEP_DAY[missing[0]] * DAY_MS)).toISOString(),
          detail,
        });
      }
    }
  }

  // 3 bis. Relances datées (aujourd'hui ou en retard).
  for (const f of (followRes.data ?? []) as { id: string; business_id: string; due_at: string; note: string }[]) {
    const b = byId.get(f.business_id);
    if (!b || closed.has(b.status) || optedOut.has(b.id)) continue; // jamais relancer un commerce fermé ou opposé (§7)
    const late = new Date(f.due_at).getTime() < now.getTime() && parisDay(new Date(f.due_at)) < parisDay(now);
    actions.push({ kind: late ? "FOLLOW_UP_LATE" : "FOLLOW_UP", key: `fu-${f.id}`, businessId: b.id, businessName: b.name, href: `/commerces/${b.id}`, at: f.due_at, detail: f.note.slice(0, 120) });
  }

  // 4. Tâches en attente de l'admin.
  for (const t of tasks) {
    if (t.status === "EXECUTED") continue;
    const kind: ActionKind | null =
      t.action_type === "EDIT_SITE"
        ? t.status === "PENDING_APPROVAL"
          ? "EDIT_TO_REVIEW"
          : null
        : t.status === "PENDING_APPROVAL"
          ? "DRAFT_TO_REVIEW"
          : "SMS_TO_SEND";
    if (!kind) continue;
    const href = kind === "EDIT_TO_REVIEW" && t.business_id ? `/commerces/${t.business_id}` : "/messages";
    actions.push({ kind, key: `task-${t.id}`, businessId: t.business_id, businessName: nameOf(t.business_id), href, at: t.created_at, detail: null });
  }

  // 5. Prochaines étapes du pipeline (ce qu'il faut faire avancer).
  const drafted = new Set(tasks.filter((t) => t.action_type === "SEND_MESSAGE" && t.business_id).map((t) => t.business_id as string));
  const count = (st: Status) => businesses.filter((b) => b.status === st).length;
  const toDraft = businesses.filter((b) => b.status === "READY_TO_SEND" && !drafted.has(b.id) && !firstSent.has(b.id)).length;
  const waiting = businesses.filter((b) => b.status === "READY_TO_SEND" && firstSent.has(b.id) && !replied.has(b.id)).length;
  const contacted = businesses.filter((b) => b.status === "READY_TO_SEND" && firstSent.has(b.id)).length;
  const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;
  const nextSteps: NextStep[] = [];
  if (count("GENERATED") > 0)
    nextSteps.push({ key: "review", count: count("GENERATED"), label: plural(count("GENERATED"), "site généré à relire", "sites générés à relire"), hint: "Vérifiez chaque site puis validez-le pour pouvoir prospecter.", href: "/pipeline", cta: "Relire" });
  if (toDraft > 0)
    nextSteps.push({ key: "draft", count: toDraft, label: plural(toDraft, "commerce prêt sans SMS", "commerces prêts sans SMS"), hint: "Lancez l'Outreach pour rédiger les premiers messages.", href: "/missions", cta: "Rédiger" });
  if (count("SCRAPED") > 0)
    nextSteps.push({ key: "generate", count: count("SCRAPED"), label: plural(count("SCRAPED"), "commerce trouvé à générer", "commerces trouvés à générer"), hint: "Générez leur site de démonstration.", href: "/pipeline", cta: "Générer" });
  if (waiting > 0)
    nextSteps.push({ key: "waiting", count: waiting, label: plural(waiting, "SMS envoyé en attente de réponse", "SMS envoyés en attente de réponse"), hint: "Rien à faire : on surveille l'ouverture des démos.", href: "/messages", cta: "Voir" });
  if (purgeable.expiredQuotes > 0)
    nextSteps.push({ key: "rgpd-devis", count: purgeable.expiredQuotes, label: plural(purgeable.expiredQuotes, "demande de devis de plus de 12 mois à supprimer", "demandes de devis de plus de 12 mois à supprimer"), hint: "RGPD : python -m scripts.purge_prospects --apply", href: "/pipeline", cta: "Voir" });
  if (purgeable.count > 0)
    nextSteps.push({ key: "rgpd", count: purgeable.count, label: plural(purgeable.count, "prospect inactif depuis 12 mois", "prospects inactifs depuis 12 mois"), hint: "RGPD : leurs données doivent être effacées (script purge_prospects.py).", href: "/pipeline", cta: "Voir" });
  if (count("SCRAPED") + count("GENERATED") + toDraft === 0)
    nextSteps.push({ key: "hunt", count: 0, label: "Plus de prospects en réserve", hint: "Lancez une chasse pour trouver de nouveaux commerces.", href: "/missions", cta: "Chasser" });

  // 6. Incidents techniques : échecs des dernières 24 h sans réussite du même type depuis.
  const since24 = now.getTime() - DAY_MS;
  const allJobs = jobs ?? [];
  const incidents: Incident[] = allJobs
    .filter((j) => j.status === "FAILED" && new Date(j.created_at).getTime() >= since24)
    .filter((j) => !allJobs.some((o) => o.kind === j.kind && o.status === "SUCCEEDED" && o.created_at > j.created_at))
    .map((j) => ({ id: j.id, kind: j.kind, at: j.created_at, error: j.error }));

  // Radar : prospects chauds + essais. Clics d'intention (migration 014) chargés pour les seuls essais ; table absente = ignoré.
  const trialIds = businesses.filter((b) => b.status === "TRIAL").map((b) => b.id);
  const clicksById = new Map<string, RadarClickDay[]>();
  if (trialIds.length > 0) {
    const clicksRes = await fetchAll<{ business_id: string; day: string; kind: string; clicks: number }>((a, z) =>
      db.from("site_clicks").select("business_id, day, kind, clicks").in("business_id", trialIds).gte("day", day30).order("business_id").order("day").order("kind").range(a, z),
    );
    if (clicksRes.error) console.error("[today] site_clicks indisponible (migration 014 ?) :", clicksRes.error.message);
    else for (const c of clicksRes.data) clicksById.set(c.business_id, [...(clicksById.get(c.business_id) ?? []), { day: c.day, kind: c.kind, clicks: c.clicks }]);
  }
  const visitsById = new Map<string, RadarVisitDay[]>();
  for (const v of visits) visitsById.set(v.business_id, [...(visitsById.get(v.business_id) ?? []), { day: v.day, visits: v.visits, lastAt: v.last_at }]);
  // Oppositions (do_not_contact OPT_OUT, §8) : SIREN entier, SIRET, fiche Google ou téléphone (clé = 9 derniers chiffres).
  // Table absente = vide (migration 009 non appliquée) ; toute autre erreur = échec fermé : aucun prospect au radar.
  const fetchDnc = (columns: string) =>
    fetchAll<OptOutRow>((a, z) => db.from("do_not_contact").select(columns).eq("reason", "OPT_OUT").order("id").range(a, z));
  let dnc = await fetchDnc("siren, siret, place_id, phone");
  if (dnc.error && !dncTableMissing(dnc.error.message) && /siret|place_id/i.test(dnc.error.message)) dnc = await fetchDnc("siren, phone");
  let dncUnreadable = !!dnc.error && !dncTableMissing(dnc.error.message);
  if (dnc.error) console.error("[today] do_not_contact :", dnc.error.message, dncUnreadable ? "(prospects masqués du radar)" : "");
  // Les colonnes contiennent des empreintes : celles des candidats viennent de la RPC dnc_digests. Échec = échec fermé.
  let dncDigests: DncDigestTable = emptyDigestTable();
  if (!dnc.error) {
    try {
      dncDigests = await loadDncDigests(
        db,
        businesses.filter((b) => b.status === "READY_TO_SEND" || b.status === "TRIAL").map((b) => ({ phone: b.phone ? normalizePhone(b.phone) : null, siret: b.siret ?? null, placeId: b.place_id ?? null })),
      );
    } catch (e) {
      dncUnreadable = true;
      console.error("[today] empreintes do_not_contact :", e instanceof Error ? e.message : e, "(prospects masqués du radar)");
    }
  }
  // Table absente ou liste illisible : pas de marquage individuel ; dncUnreadable masque déjà les prospects (échec fermé).
  const isOptedOut = dnc.error || dncUnreadable ? () => false : optOutMatcher(dnc.data, dncDigests);
  const dncBlocked = (b: BusinessRow): boolean =>
    (dncUnreadable && b.status === "READY_TO_SEND") || isOptedOut({ phone: b.phone ?? null, siret: b.siret ?? null, placeId: b.place_id ?? null });
  const radarInput: RadarBusiness[] = businesses
    .filter((b) => b.status === "READY_TO_SEND" || b.status === "TRIAL")
    .map((b) => ({
      businessId: b.id,
      name: b.name,
      niche: b.niche ?? null,
      city: b.city ?? null,
      phone: b.phone ? normalizePhone(b.phone) : null,
      status: b.status,
      statusChangedAt: b.status_changed_at ?? null,
      visits: visitsById.get(b.id) ?? [],
      clicks: clicksById.get(b.id) ?? [],
      firstSent: firstSent.get(b.id) ?? null,
      lastMessageDirection: last.get(b.id)?.direction ?? null,
      optedOut: optedOut.has(b.id) || dncBlocked(b),
      lastContact: lastContact.get(b.id) ?? null,
    }));
  // Sans les visites, le radar inventerait des « essais silencieux » : il n'est pas construit (la page l'indique).
  const radar = visitsAvailable ? buildRadar(radarInput, now, TRIAL_DAYS) : [];

  actions.sort((a, b) => ACTION_PRIORITY[a.kind] - ACTION_PRIORITY[b.kind] || Date.parse(b.at) - Date.parse(a.at));

  // Entonnoir : commerces trouvés ces 30 derniers jours et jusqu'où ils sont allés.
  const cohort = businesses.filter((b) => new Date(b.created_at) >= since30);
  const generated = new Set(generatedRes.data.map((r) => r.id));
  const visitedAfterSms = (id: string) => {
    const s = firstSent.get(id);
    const a = visitAgg.get(id);
    return Boolean(s && a && a.lastAt > s);
  };
  // Entonnoir emboîté : chaque étape ne compte que les commerces ayant franchi la précédente
  // (exception : « Démos ouvertes » est facultative — un commerçant peut répondre sans ouvrir le lien —,
  //  les étapes suivantes partent donc des « SMS envoyés »). Taux toujours ≤ 100 %.
  const isTrial = (b: BusinessRow) => ["TRIAL", "ACTIVE", "PAST_DUE", "CHURNED"].includes(b.status);
  const sGenerated = cohort.filter((b) => generated.has(b.id));
  const sSent = sGenerated.filter((b) => firstSent.has(b.id));
  const sVisited = sSent.filter((b) => visitedAfterSms(b.id));
  const sReplied = sSent.filter((b) => replied.has(b.id));
  const sTrial = sReplied.filter(isTrial);
  const sClient = sTrial.filter((b) => b.status === "ACTIVE" || b.status === "PAST_DUE");
  const counts: [string, string, number, number | null][] = [
    ["found", "Trouvés", cohort.length, null],
    ["generated", "Sites générés", sGenerated.length, cohort.length],
    ["sent", "SMS envoyés", sSent.length, sGenerated.length],
    ["visited", "Démos ouvertes", sVisited.length, sSent.length],
    ["replied", "Réponses", sReplied.length, sSent.length],
    ["trial", "Essais", sTrial.length, sReplied.length],
    ["client", "Clients", sClient.length, sTrial.length],
  ];
  const BASE: Record<string, string> = { generated: "Trouvés", sent: "Sites générés", visited: "SMS envoyés", replied: "SMS envoyés", trial: "Réponses", client: "Essais" };
  const funnel: FunnelStep[] = counts.map(([key, label, n, base]) => ({
    key,
    label,
    count: n,
    rateFromPrevious: base === null || base === 0 ? null : n / base,
    baseLabel: BASE[key] ?? null,
    baseCount: base,
  }));

  const demos: DemoVisits[] = [...visitAgg.entries()]
    .flatMap(([businessId, a]) => {
      const b = byId.get(businessId);
      if (!b) return [];
      const s = firstSent.get(businessId);
      return [{ businessId, name: b.name, slug: b.slug, status: b.status, visits7d: a.v7, visits30d: a.v30, lastAt: a.lastAt, afterSms: Boolean(s && a.lastAt > s) }];
    })
    .sort((x, y) => Date.parse(y.lastAt) - Date.parse(x.lastAt));

  const inWeek = (iso: string) => new Date(iso) >= since7;
  return {
    actions,
    radar,
    nextSteps,
    configNotice,
    week: {
      sitesGenerated: versionsRes.count ?? 0,
      smsSent: messages.filter((m) => m.direction === "OUTBOUND" && m.channel === "SMS" && inWeek(m.created_at)).length,
      replies: messages.filter((m) => m.direction === "INBOUND" && inWeek(m.created_at)).length,
      visits: demos.reduce((n, d) => n + d.visits7d, 0),
    },
    pipeline: PIPELINE_COLUMNS.map((st) => ({ status: st, label: STATUS_LABELS[st], count: count(st) })),
    incidents,
    newQuotes,
    newContactRequests,
    sendingWindow: isSendingWindow(now),
    stats: {
      energy,
      visits7d: demos.reduce((n, d) => n + d.visits7d, 0),
      trials: businesses.filter((b) => b.status === "TRIAL").length,
      clients: businesses.filter((b) => b.status === "ACTIVE" || b.status === "PAST_DUE").length,
      reserve: count("SCRAPED") + count("GENERATED") + count("READY_TO_SEND") - contacted,
    },
    funnel,
    demos,
    visitsAvailable,
    jobsAvailable: jobs !== null,
  };
}
