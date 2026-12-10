import "server-only";

import { emptyDigestTable, type DncDigestTable } from "@/lib/dnc";
import { loadDncDigests } from "@/lib/dnc-server";
import { normalizePhone } from "@/lib/hunter";
import { CLIENT_STATUSES, sortClients, type ClientRow } from "@/lib/clients";
import { optOutMatcher, type OptOutRow } from "@/lib/radar";
import type { Plan } from "@/lib/plan";
import { adminDb } from "@/lib/supabase/admin";
import { trialDay } from "@/lib/trial-sequence";

export type ClientItem = ClientRow & { phone: string | null; plan: Plan | null; optedOut: boolean };
export type ClientsResult = { items: ClientItem[]; dncUnreadable: boolean; /** Table do_not_contact absente : personne n'est marqué « opposition ». */ dncMissing?: boolean; error: string | null };

type DbError = { code?: string; message: string };
type Page = { data: unknown[] | null; error: DbError | null };
const SIZE = 1000;

async function readAll<T>(page: (from: number, to: number) => PromiseLike<Page>): Promise<{ rows: T[]; error: DbError | null }> {
  const rows: T[] = [];
  for (let from = 0; from < 50_000; from += SIZE) {
    const { data, error } = await page(from, from + SIZE - 1);
    if (error) return { rows, error };
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < SIZE) break;
  }
  return { rows, error: null };
}

const tableMissing = (e: DbError) => e.code === "42P01" || e.code === "PGRST205" || /does not exist|could not find the table/i.test(e.message);

type Row = { id: string; name: string; status: ClientRow["status"]; phone: string | null; siret: string | null; place_id: string | null; plan?: Plan | null; status_changed_at?: string | null };

/** Essais, clients et impayés, triés ; opposition lue comme dans today.ts (table absente = vide, autre erreur = échec fermé). */
export async function getClients(now: Date = new Date()): Promise<ClientsResult> {
  const db = adminDb();
  const base = "id, name, status, phone, siret, place_id:raw_data->>google_place_id";
  const fetchRows = (columns: string) =>
    readAll<Row>((a, z) => db.from("businesses").select(columns).in("status", [...CLIENT_STATUSES]).order("id").range(a, z));
  let res = await fetchRows(`${base}, plan, status_changed_at`);
  // plan (migration 010) / status_changed_at (008) absents : on relit sans.
  if (res.error && (res.error.code === "42703" || res.error.code === "PGRST204" || /column .*(plan|status_changed_at)|(plan|status_changed_at).* does not exist/i.test(res.error.message))) res = await fetchRows(base);
  if (res.error) {
    console.error("[dashboard] clients :", res.error);
    return { items: [], dncUnreadable: false, error: "Lecture des essais et clients impossible." };
  }

  const fetchDnc = (columns: string) =>
    readAll<OptOutRow>((a, z) => db.from("do_not_contact").select(columns).eq("reason", "OPT_OUT").order("id").range(a, z));
  let dnc = await fetchDnc("siren, siret, place_id, phone");
  if (dnc.error && !tableMissing(dnc.error) && /siret|place_id/i.test(dnc.error.message)) dnc = await fetchDnc("siren, phone");
  let dncUnreadable = !!dnc.error && !tableMissing(dnc.error);
  if (dnc.error) console.error("[dashboard] do_not_contact :", dnc.error.message, dncUnreadable ? "(boutons de contact masqués)" : "");
  // Empreintes des clés des candidats (RPC dnc_digests) ; échec = liste illisible (échec fermé).
  let digests: DncDigestTable = emptyDigestTable();
  if (!dnc.error) {
    try {
      digests = await loadDncDigests(db, res.rows.map((r) => ({ phone: r.phone ? normalizePhone(r.phone) : null, siret: r.siret, placeId: r.place_id })));
    } catch (e) {
      dncUnreadable = true;
      console.error("[dashboard] empreintes do_not_contact :", e instanceof Error ? e.message : e, "(boutons de contact masqués)");
    }
  }
  // Table absente ou liste illisible : personne n'est marqué « opposition » ici ; dncUnreadable masque déjà les boutons.
  const isOptedOut = dnc.error || dncUnreadable ? () => false : optOutMatcher(dnc.rows, digests);

  const items: ClientItem[] = res.rows.map((r) => {
    const phone = r.phone ? normalizePhone(r.phone) : null;
    return {
      id: r.id,
      name: r.name,
      status: r.status,
      phone,
      plan: r.plan ?? null,
      trialDay: r.status === "TRIAL" && r.status_changed_at ? trialDay(r.status_changed_at, now) : null,
      optedOut: isOptedOut({ phone, siret: r.siret, placeId: r.place_id }),
    };
  });
  return { items: sortClients(items), dncUnreadable, dncMissing: !!dnc.error && tableMissing(dnc.error), error: null };
}
