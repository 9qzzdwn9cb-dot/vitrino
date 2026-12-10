import "server-only";

import { adminDb } from "@/lib/supabase/admin";

/**
 * CRM (migration 009) : contact, journal unifié, relances, mémoire client.
 * Le journal fusionne à la lecture les tables existantes (messages, visites, versions du site,
 * statuts) et les notes manuelles (crm_events) : une seule source de vérité par type d'événement.
 */

export const CRM_EVENT_KINDS = ["NOTE", "CALL", "SMS", "EMAIL", "VISIT", "OTHER"] as const;
export type CrmEventKind = (typeof CRM_EVENT_KINDS)[number];
export const CRM_EVENT_LABELS: Record<CrmEventKind, string> = {
  NOTE: "Note",
  CALL: "Appel",
  SMS: "SMS envoyé",
  EMAIL: "E-mail",
  VISIT: "Passage en boutique",
  OTHER: "Autre",
};
/** Contacts « de notre part » : ils clôturent une réponse du commerçant en attente. */
export const CONTACT_KINDS: CrmEventKind[] = ["CALL", "SMS", "EMAIL", "VISIT"];

export const FACT_CATEGORIES = ["HORAIRES", "PREFERENCE", "INTERDIT", "INFO"] as const;
export type FactCategory = (typeof FACT_CATEGORIES)[number];
export const FACT_CATEGORY_LABELS: Record<FactCategory, string> = {
  HORAIRES: "Horaires",
  PREFERENCE: "Préférence",
  INTERDIT: "À ne pas faire",
  INFO: "Info",
};

export const LIMITS = { contactName: 120, bestTime: 120, tags: 10, tag: 30, event: 4000, followUp: 500, fact: 300 } as const;

export type JournalSource = "MANUAL" | "MESSAGE_IN" | "MESSAGE_OUT" | "VISITS" | "SITE" | "STATUS";

export type JournalEntry = {
  key: string;
  source: JournalSource;
  /** Pour MANUAL : type de note ; sinon null. */
  kind: CrmEventKind | null;
  /** id de la ligne crm_events (supprimable) ; null pour les événements dérivés. */
  eventId: string | null;
  at: string;
  title: string;
  content: string | null;
  by: string | null;
};

export type FollowUp = { id: string; dueAt: string; note: string; doneAt: string | null; createdBy: string | null };
export type ClientFact = {
  id: string;
  fact: string;
  category: FactCategory;
  source: "ADMIN" | "CONCIERGE";
  status: "ACTIVE" | "PROPOSED" | "ARCHIVED";
  createdAt: string;
};
export type Contact = { contactName: string | null; bestTime: string | null; tags: string[] };

export type CrmData = {
  /** false : migration 009 non appliquée (le reste de la fiche fonctionne). */
  available: boolean;
  contact: Contact;
  journal: JournalEntry[];
  followUps: FollowUp[];
  facts: ClientFact[];
};

const STATUS_WORDS: Record<string, string> = {
  SCRAPED: "Trouvé",
  GENERATED: "Site généré, à valider",
  READY_TO_SEND: "Prêt à envoyer",
  TRIAL: "Essai gratuit",
  ACTIVE: "Client",
  PAST_DUE: "Paiement échoué (impayé)",
  CHURNED: "Résilié",
  DISCARDED: "Écarté",
};
const VERSION_WORDS: Record<string, string> = { COPYWRITER: "Site généré", EDIT: "Site modifié", RESTORE: "Retour à une version précédente" };

const JOURNAL_LIMIT = 300;

export async function getCrm(businessId: string): Promise<CrmData> {
  const db = adminDb();
  const [contactRes, eventsRes, statusRes, followRes, factsRes, messagesRes, visitsRes, versionsRes] = await Promise.all([
    db.from("businesses").select("contact_name, best_time, tags").eq("id", businessId).maybeSingle(),
    db.from("crm_events").select("id, kind, content, occurred_at, created_by").eq("business_id", businessId).order("occurred_at", { ascending: false }).limit(JOURNAL_LIMIT),
    db.from("status_history").select("id, from_status, to_status, changed_at").eq("business_id", businessId).order("changed_at", { ascending: false }).limit(100),
    db.from("follow_ups").select("id, due_at, note, done_at, created_by").eq("business_id", businessId).order("due_at", { ascending: true }).limit(100),
    db.from("client_facts").select("id, fact, category, source, status, created_at").eq("business_id", businessId).neq("status", "ARCHIVED").order("created_at", { ascending: false }).limit(100),
    db.from("messages").select("id, direction, channel, content, created_at").eq("business_id", businessId).order("created_at", { ascending: false }).limit(JOURNAL_LIMIT),
    db.from("site_visits").select("day, visits, last_at").eq("business_id", businessId).order("day", { ascending: false }).limit(90),
    db.from("site_config_versions").select("id, source, note, created_by, created_at").eq("business_id", businessId).order("created_at", { ascending: false }).limit(100),
  ]);

  const available = !contactRes.error && !eventsRes.error;
  if (!available) console.error("[crm] migration 009 absente ou erreur :", contactRes.error?.message ?? eventsRes.error?.message);

  const journal: JournalEntry[] = [];
  for (const e of eventsRes.data ?? []) {
    const kind = e.kind as CrmEventKind;
    journal.push({ key: `e-${e.id}`, source: "MANUAL", kind, eventId: e.id, at: e.occurred_at, title: CRM_EVENT_LABELS[kind] ?? kind, content: e.content, by: e.created_by });
  }
  for (const m of messagesRes.data ?? []) {
    const inbound = m.direction === "INBOUND";
    journal.push({
      key: `m-${m.id}`,
      source: inbound ? "MESSAGE_IN" : "MESSAGE_OUT",
      kind: null,
      eventId: null,
      at: m.created_at,
      title: `${inbound ? "Réponse reçue" : "Message envoyé"} (${m.channel})`,
      content: m.content,
      by: null,
    });
  }
  for (const v of visitsRes.data ?? []) {
    journal.push({
      key: `v-${v.day}`,
      source: "VISITS",
      kind: null,
      eventId: null,
      at: v.last_at,
      title: `${v.visits} visite${v.visits > 1 ? "s" : ""} de la démo`,
      content: null,
      by: null,
    });
  }
  for (const s of versionsRes.data ?? []) {
    journal.push({ key: `s-${s.id}`, source: "SITE", kind: null, eventId: null, at: s.created_at, title: VERSION_WORDS[s.source] ?? "Site mis à jour", content: s.note, by: s.created_by });
  }
  for (const h of statusRes.data ?? []) {
    journal.push({
      key: `h-${h.id}`,
      source: "STATUS",
      kind: null,
      eventId: null,
      at: h.changed_at,
      title: `Statut : ${STATUS_WORDS[h.to_status] ?? h.to_status}`,
      content: null,
      by: null,
    });
  }
  journal.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return {
    available,
    contact: {
      contactName: (contactRes.data?.contact_name as string | null) ?? null,
      bestTime: (contactRes.data?.best_time as string | null) ?? null,
      tags: (contactRes.data?.tags as string[] | null) ?? [],
    },
    journal: journal.slice(0, JOURNAL_LIMIT),
    followUps: (followRes.data ?? []).map((f) => ({ id: f.id, dueAt: f.due_at, note: f.note, doneAt: f.done_at, createdBy: f.created_by })),
    facts: (factsRes.data ?? []).map((f) => ({
      id: f.id,
      fact: f.fact,
      category: f.category as FactCategory,
      source: f.source as ClientFact["source"],
      status: f.status as ClientFact["status"],
      createdAt: f.created_at,
    })),
  };
}

export type CommerceRow = {
  id: string;
  name: string;
  slug: string;
  status: string;
  niche: string;
  phone: string | null;
  contactName: string | null;
  tags: string[];
  nextFollowUp: string | null;
  lastActivity: string;
};

/** Liste « Commerces » (tableau) : tous les commerces avec prochaine relance et dernière activité. */
export async function listCommerces(): Promise<{ rows: CommerceRow[]; available: boolean }> {
  const db = adminDb();
  const page = 1000;
  type B = { id: string; name: string; slug: string; status: string; niche: string; phone: string | null; contact_name?: string | null; tags?: string[] | null; created_at: string; status_changed_at?: string | null };
  const businesses: B[] = [];
  let available = true;
  for (let from = 0; from < 50_000; from += page) {
    let res: { data: unknown[] | null; error: { message: string } | null } = await db.from("businesses").select("id, name, slug, status, niche, phone, contact_name, tags, created_at, status_changed_at").order("created_at", { ascending: false }).range(from, from + page - 1);
    if (res.error && from === 0) {
      available = false;
      res = await db.from("businesses").select("id, name, slug, status, niche, phone, created_at").order("created_at", { ascending: false }).range(from, from + page - 1);
    }
    if (res.error) throw new Error("Lecture des commerces impossible.");
    businesses.push(...((res.data ?? []) as B[]));
    if ((res.data ?? []).length < page) break;
  }

  const nextFollow = new Map<string, string>();
  const lastEvent = new Map<string, string>();
  if (available) {
    const [follow, events] = await Promise.all([
      db.from("follow_ups").select("business_id, due_at").is("done_at", null).order("due_at", { ascending: true }).limit(5000),
      db.from("crm_events").select("business_id, occurred_at").order("occurred_at", { ascending: false }).limit(5000),
    ]);
    for (const f of follow.data ?? []) if (!nextFollow.has(f.business_id)) nextFollow.set(f.business_id, f.due_at);
    for (const e of events.data ?? []) if (!lastEvent.has(e.business_id)) lastEvent.set(e.business_id, e.occurred_at);
  }

  const rows = businesses.map((b) => {
    const candidates = [b.created_at, b.status_changed_at ?? null, lastEvent.get(b.id) ?? null].filter((x): x is string => Boolean(x));
    return {
      id: b.id,
      name: b.name,
      slug: b.slug,
      status: b.status,
      niche: b.niche,
      phone: b.phone,
      contactName: b.contact_name ?? null,
      tags: b.tags ?? [],
      nextFollowUp: nextFollow.get(b.id) ?? null,
      lastActivity: candidates.sort().at(-1) ?? b.created_at,
    };
  });
  return { rows, available };
}
