import "server-only";

import { emptyDigestTable, dncKeys, type DncDigestTable } from "@/lib/dnc";
import { loadDncDigests } from "@/lib/dnc-server";
import { isMobile } from "@/lib/hunter";
import { OPT_OUT_RE } from "@/lib/opt-out";
import { adminDb } from "@/lib/supabase/admin";

export type CallItem = { id: string; name: string; city: string | null; contactName: string | null; phone: string };
export type CallListResult = { items: CallItem[]; error: string | null };

type DbError = { code?: string; message: string };
type Page = { data: unknown[] | null; error: DbError | null };
type Row = {
  id: string;
  name: string;
  phone: string | null;
  city: string | null;
  siret: string | null;
  place_id: string | null;
  contact_name?: string | null;
};
type Dnc = { siren?: string | null; siret?: string | null; place_id?: string | null; phone?: string | null };

const SIZE = 1000;

/** Lit toutes les pages (PostgREST plafonne à 1000 lignes). */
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

const FAIL = "Liste d’opposition illisible : la liste « À appeler » est masquée par précaution.";

/** Commerces prêts à contacter dont le numéro n'est pas un mobile : à appeler. Échec fermé si une liste d'exclusion est illisible. */
export async function getCallList(): Promise<CallListResult> {
  const db = adminDb();
  const base = "id, name, phone, siret, city:raw_data->>city, place_id:raw_data->>google_place_id";
  const fetchBusinesses = (columns: string) =>
    readAll<Row>((a, z) => db.from("businesses").select(columns).eq("status", "READY_TO_SEND").not("phone", "is", null).order("id").range(a, z));
  let res = await fetchBusinesses(`${base}, contact_name`);
  // contact_name vient de la migration 009 : absent = on lit sans.
  if (res.error && /contact_name/i.test(res.error.message)) res = await fetchBusinesses(base);
  if (res.error) {
    console.error("[dashboard] liste à appeler :", res.error);
    return { items: [], error: "Lecture de la liste « À appeler » impossible." };
  }
  const candidates = res.rows.filter((r): r is Row & { phone: string } => !!r.phone && !isMobile(r.phone));
  if (candidates.length === 0) return { items: [], error: null };

  // Liste d'opposition (do_not_contact). Table absente = vide ; toute autre erreur = échec fermé.
  const fetchDnc = (columns: string) => readAll<Dnc>((a, z) => db.from("do_not_contact").select(columns).order("id").range(a, z));
  let dnc = await fetchDnc("siren, siret, place_id, phone");
  if (dnc.error && !tableMissing(dnc.error) && /siret|place_id/i.test(dnc.error.message)) dnc = await fetchDnc("siren, phone");
  if (dnc.error && !tableMissing(dnc.error)) {
    console.error("[dashboard] do_not_contact :", dnc.error);
    return { items: [], error: FAIL };
  }
  const dncRows = dnc.error ? [] : dnc.rows;
  // Les colonnes contiennent des empreintes : on calcule celles des candidats (RPC dnc_digests). Échec = liste masquée.
  let digests: DncDigestTable = emptyDigestTable();
  if (!dnc.error) {
    try {
      digests = await loadDncDigests(db, candidates.map((c) => ({ phone: c.phone, siret: c.siret, placeId: c.place_id })));
    } catch (e) {
      console.error("[dashboard] empreintes do_not_contact :", e instanceof Error ? e.message : e);
      return { items: [], error: FAIL };
    }
  }
  const sirens = new Set(dncRows.flatMap((d) => (d.siren ? [d.siren] : [])));
  const sirets = new Set(dncRows.flatMap((d) => (d.siret ? [d.siret] : [])));
  const places = new Set(dncRows.flatMap((d) => (d.place_id ? [d.place_id] : [])));
  const phones = new Set(dncRows.flatMap((d) => (d.phone ? [d.phone] : [])));
  // Échec fermé : une clé valide sans empreinte préparée compte comme bloquée.
  const blocked = (kind: keyof DncDigestTable, key: string | null, list: Set<string>) => {
    if (key === null) return false;
    const d = digests[kind].get(key);
    return d === undefined ? !dnc.error : list.has(d);
  };

  const ids = new Set(candidates.map((c) => c.id));
  // Opposition exprimée dans un message entrant.
  const inbound = await readAll<{ business_id: string; content: string }>((a, z) =>
    db.from("messages").select("business_id, content").eq("direction", "INBOUND").order("id").range(a, z),
  );
  if (inbound.error) {
    console.error("[dashboard] messages entrants :", inbound.error);
    return { items: [], error: FAIL };
  }
  const optedOut = new Set(inbound.rows.filter((m) => ids.has(m.business_id) && OPT_OUT_RE.test(m.content)).map((m) => m.business_id));

  // Appels déjà faits (bouton « Appelé »). Table absente (migration 009) : aucun appel enregistré.
  const calls = await readAll<{ business_id: string }>((a, z) =>
    db.from("crm_events").select("business_id").eq("kind", "CALL").order("id").range(a, z),
  );
  if (calls.error && !tableMissing(calls.error)) {
    console.error("[dashboard] appels :", calls.error);
    return { items: [], error: "Lecture des appels déjà passés impossible : liste masquée par précaution." };
  }
  const called = new Set(calls.error ? [] : calls.rows.map((c) => c.business_id));

  const items = candidates
    .filter((c) => {
      if (optedOut.has(c.id) || called.has(c.id)) return false;
      const k = dncKeys({ phone: c.phone, siret: c.siret, placeId: c.place_id });
      return !(blocked("phone", k.phone, phones) || blocked("siret", k.siret, sirets) || blocked("siren", k.siren, sirens) || blocked("place_id", k.place_id, places));
    })
    .map((c) => ({ id: c.id, name: c.name, city: c.city, contactName: c.contact_name ?? null, phone: c.phone }))
    .sort((a, b) => a.name.localeCompare(b.name, "fr"));
  return { items, error: null };
}
