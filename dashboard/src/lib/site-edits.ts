import "server-only";

import { adminDb } from "@/lib/supabase/admin";

import type { EditChange, EditHistoryItem, SitePhoto, SiteVersion } from "./site-edits-types";

export const EDITABLE_STATUSES = ["GENERATED", "READY_TO_SEND", "TRIAL", "ACTIVE", "PAST_DUE"];

type RawChange = Partial<EditChange> & Record<string, unknown>;

function parseChanges(value: unknown): EditChange[] {
  if (!Array.isArray(value)) return [];
  return (value as RawChange[]).flatMap((c, i) =>
    c && typeof c === "object"
      ? [
          {
            index: typeof c.index === "number" ? c.index : i,
            op: typeof c.op === "string" ? c.op : "",
            label: typeof c.label === "string" ? c.label : "Modification",
            before: typeof c.before === "string" ? c.before : null,
            after: typeof c.after === "string" ? c.after : null,
            editable: c.editable === true,
          },
        ]
      : [],
  );
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** Propositions en attente + dernières décisions pour un commerce. */
export async function listEditTasks(businessId: string) {
  const db = adminDb();
  const [pending, history] = await Promise.all([
    db
      .from("agent_tasks")
      .select("id, payload, created_at")
      .eq("business_id", businessId)
      .eq("action_type", "EDIT_SITE")
      .eq("status", "PENDING_APPROVAL")
      .order("created_at", { ascending: false }),
    db
      .from("agent_tasks")
      .select("id, status, payload, created_at")
      .eq("business_id", businessId)
      .eq("action_type", "EDIT_SITE")
      .in("status", ["EXECUTED", "REJECTED"])
      .order("created_at", { ascending: false })
      .limit(10),
  ]);
  if (pending.error) throw new Error(`Lecture des propositions impossible : ${pending.error.message}`);
  if (history.error) throw new Error(`Lecture de l'historique impossible : ${history.error.message}`);
  return {
    pending: pending.data.map((t) => {
      const p = (t.payload ?? {}) as Record<string, unknown>;
      return {
        id: t.id as string,
        request: typeof p.request === "string" ? p.request : "",
        summary: typeof p.summary === "string" ? p.summary : "",
        changes: parseChanges(p.changes),
        unsupported: strings(p.unsupported),
        createdAt: t.created_at as string,
      };
    }),
    history: history.data.map(
      (t): EditHistoryItem => ({
        id: t.id as string,
        applied: t.status === "EXECUTED",
        request: typeof (t.payload as Record<string, unknown> | null)?.request === "string" ? ((t.payload as { request: string }).request) : "",
        createdAt: t.created_at as string,
      }),
    ),
  };
}

/** 15 dernières versions (sans site_config). `null` si la table n'existe pas encore (migration 007). */
export async function listVersions(businessId: string): Promise<SiteVersion[] | null> {
  const { data, error } = await adminDb()
    .from("site_config_versions")
    .select("id, source, note, created_by, created_at")
    .eq("business_id", businessId)
    .order("created_at", { ascending: false })
    .limit(15);
  if (error) {
    console.warn("[dashboard] site_config_versions indisponible", error.message);
    return null;
  }
  return data.map((v) => ({
    id: v.id as string,
    source: v.source as string,
    note: (v.note as string | null) ?? null,
    createdBy: (v.created_by as string | null) ?? null,
    createdAt: v.created_at as string,
  }));
}

/** Photos ajoutées par l'admin (businesses.raw_data->uploads). */
export async function listUploads(businessId: string): Promise<SitePhoto[]> {
  const { data, error } = await adminDb().from("businesses").select("uploads:raw_data->uploads").eq("id", businessId).maybeSingle();
  if (error || !data || !Array.isArray(data.uploads)) return [];
  return (data.uploads as Record<string, unknown>[]).flatMap((u) =>
    typeof u?.url === "string" && /^https?:\/\//i.test(u.url)
      ? [{ url: u.url, alt: typeof u.alt === "string" ? u.alt : "", kind: typeof u.kind === "string" ? u.kind : "" }]
      : [],
  );
}
