import "server-only";

import { adminDb } from "@/lib/supabase/admin";
import { isMissingHunterColumn, type SiretStatus } from "@/lib/hunter";
import { isLeadSource, type LeadSource } from "@/lib/add-business";
import type { Status } from "@/lib/status";

export type BusinessCard = {
  id: string;
  slug: string;
  name: string;
  niche: string;
  status: Status;
  city: string | null;
  rating: number | null;
  reviewCount: number | null;
  auditScore: number | null;
  oldWebsiteUrl: string | null;
  hasSite: boolean;
  createdAt: string;
  /** 0-100 ; null = commerce ancien (avant Hunter v2) ou migration 011 absente. */
  sellabilityScore: number | null;
  siretStatus: SiretStatus;
  /** Provenance (migration 034) ; HUNTER si la colonne est absente. */
  leadSource: LeadSource;
};

export type RawData = {
  city?: string;
  rating?: number | null;
  review_count?: number;
  photos?: string[];
  opening_hours?: string[];
  legal?: { company_name?: string; siret?: string; head_office_address?: string; director?: string | null };
} | null;

export type BusinessDetail = BusinessCard & {
  phone: string | null;
  email: string | null;
  address: string | null;
  siret: string | null;
  customDomain: string | null;
  customDomainConfirmedAt: string | null;
  rawData: RawData;
  updatedAt: string;
};

export type AgentTask = {
  id: string;
  agentName: string;
  actionType: string;
  status: string;
  payload: Record<string, unknown> | null;
  createdAt: string;
};

type Row = {
  id: string;
  slug: string;
  name: string;
  niche: string;
  status: Status;
  audit_score: number | null;
  old_website_url: string | null;
  created_at: string;
  updated_at: string;
  has_site: boolean | null;
  city: string | null;
  rating: string | number | null;
  review_count: string | number | null;
  sellability_score?: number | null;
  siret_status?: string | null;
  lead_source?: string | null;
};

const CARD_COLUMNS =
  "id, slug, name, niche, status, audit_score, old_website_url, created_at, updated_at, " +
  "has_site:site_config->hero, city:raw_data->>city, rating:raw_data->>rating, review_count:raw_data->>review_count";

const HUNTER_COLUMNS = ", sellability_score, siret_status";
const LEAD_COLUMNS = ", lead_source";

/** Colonne lead_source absente (migration 034 non appliquée). */
const isMissingLeadColumn = (error: { code?: string; message: string }): boolean =>
  /lead_source/i.test(error.message) && (error.code === "42703" || error.code === "PGRST204" || /column .* does not exist|could not find/i.test(error.message));

/** Lecture tolérante : essaie avec lead_source, puis sans, puis sans les colonnes Hunter. */
async function readTolerant<T extends { data: unknown; error: { code?: string; message: string } | null }>(read: (columns: string) => PromiseLike<T>): Promise<T> {
  let result = await read(CARD_COLUMNS + HUNTER_COLUMNS + LEAD_COLUMNS);
  if (result.error && isMissingLeadColumn(result.error)) result = await read(CARD_COLUMNS + HUNTER_COLUMNS);
  if (result.error && isMissingHunterColumn(result.error)) result = await read(CARD_COLUMNS);
  return result;
}

const num = (value: string | number | null): number | null =>
  value === null || value === "" ? null : Number(value);

function toCard(row: Row): BusinessCard {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    niche: row.niche,
    status: row.status,
    city: row.city,
    rating: num(row.rating),
    reviewCount: num(row.review_count),
    auditScore: row.audit_score,
    oldWebsiteUrl: row.old_website_url,
    hasSite: !!row.has_site,
    createdAt: row.created_at,
    sellabilityScore: row.sellability_score ?? null,
    siretStatus: row.siret_status === "TO_VERIFY" ? "TO_VERIFY" : "VERIFIED",
    leadSource: isLeadSource(row.lead_source) ? row.lead_source : "HUNTER",
  };
}

export async function listBusinesses(): Promise<BusinessCard[]> {
  const read = (columns: string) =>
    adminDb().from("businesses").select(columns).order("updated_at", { ascending: false }).limit(500);
  const { data, error } = await readTolerant(read);
  if (error) throw new Error(`Lecture des commerces impossible : ${error.message}`);
  return (data as unknown as Row[]).map(toCard);
}

export async function getBusiness(id: string): Promise<BusinessDetail | null> {
  const read = (columns: string) =>
    adminDb().from("businesses").select(`${columns}, phone, email, address, siret, custom_domain, custom_domain_confirmed_at, raw_data`).eq("id", id).maybeSingle();
  const { data, error } = await readTolerant(read);
  if (error) throw new Error(`Lecture du commerce impossible : ${error.message}`);
  if (!data) return null;
  const row = data as unknown as Row & {
    phone: string | null;
    email: string | null;
    address: string | null;
    siret: string | null;
    custom_domain: string | null;
    custom_domain_confirmed_at: string | null;
    raw_data: RawData;
  };
  return {
    ...toCard(row),
    phone: row.phone,
    email: row.email,
    address: row.address,
    siret: row.siret,
    customDomain: row.custom_domain,
    customDomainConfirmedAt: row.custom_domain_confirmed_at ?? null,
    rawData: row.raw_data,
    updatedAt: row.updated_at,
  };
}

export async function listBusinessTasks(businessId: string): Promise<AgentTask[]> {
  const { data, error } = await adminDb()
    .from("agent_tasks")
    .select("id, agent_name, action_type, status, payload, created_at")
    .eq("business_id", businessId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(`Lecture de l'historique impossible : ${error.message}`);
  return data.map((t) => ({
    id: t.id,
    agentName: t.agent_name,
    actionType: t.action_type,
    status: t.status,
    payload: t.payload,
    createdAt: t.created_at,
  }));
}
