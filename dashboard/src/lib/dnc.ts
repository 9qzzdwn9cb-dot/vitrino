/**
 * Liste d'opposition hachée (migration 020) : module PUR, testable avec `node --test`.
 * La base ne contient que des empreintes HMAC ; pour comparer, on demande l'empreinte des clés des
 * commerces candidats à la RPC `dnc_digests` (réservée à la clé secrète serveur), puis on compare les empreintes.
 */

export type DncKind = "siren" | "siret" | "phone" | "place_id";
/** Table `valeur normalisée -> empreinte (64 hexadécimaux)`, par type de clé. */
export type DncDigestTable = Record<DncKind, Map<string, string>>;
export type DncCandidate = { phone: string | null; siret: string | null; placeId: string | null };
/** Clés normalisées valides d'un commerce (une clé absente ou invalide n'est pas listée : elle ne peut pas être en liste). */
export type DncKeys = { siren: string | null; siret: string | null; phone: string | null; place_id: string | null };

/** Limite de la RPC (migration 020). */
export const DNC_BATCH_MAX = 5000;
const HEX64 = /^[0-9a-f]{64}$/;
const KINDS: readonly DncKind[] = ["siren", "siret", "phone", "place_id"];

/** 9 derniers chiffres d'un numéro, ou null s'il en contient moins de 9. */
export function phoneKey(phone: string | null | undefined): string | null {
  const k = (phone ?? "").replace(/\D/g, "").slice(-9);
  return k.length === 9 ? k : null;
}

/** Clés normalisées d'un commerce, filtrées selon les formats acceptés par la RPC (une valeur invalide ferait échouer le lot). */
export function dncKeys(b: DncCandidate): DncKeys {
  // Même normalisation que backend/core/dnc.py (siret_key, siren_of) : chiffres seuls.
  const digits = (b.siret ?? "").replace(/\D/g, "");
  const siret = digits.length === 14 ? digits : null;
  const placeId = b.placeId && b.placeId.length >= 1 && b.placeId.length <= 300 ? b.placeId : null;
  return { siren: digits.length >= 9 ? digits.slice(0, 9) : null, siret, phone: phoneKey(b.phone), place_id: placeId };
}

export const emptyDigestTable = (): DncDigestTable => ({ siren: new Map(), siret: new Map(), phone: new Map(), place_id: new Map() });

export type DncRpcResult = { data: unknown; error: { message: string } | null };
export type DncRpc = (args: { p_kinds: string[]; p_values: string[] }) => Promise<DncRpcResult>;

/**
 * Empreintes des clés des candidats, en lots de `batchSize` (5000 max) via la RPC.
 * Lève une erreur si la RPC échoue ou répond de travers : l'appelant doit alors échouer fermé.
 */
export async function prepareDncDigests(rpc: DncRpc, candidates: DncCandidate[], batchSize: number = DNC_BATCH_MAX): Promise<DncDigestTable> {
  const size = Math.min(Math.max(1, Math.floor(batchSize)), DNC_BATCH_MAX);
  const table = emptyDigestTable();
  const seen = new Set<string>();
  const pairs: { kind: DncKind; value: string }[] = [];
  for (const c of candidates) {
    const keys = dncKeys(c);
    for (const kind of KINDS) {
      const value = keys[kind];
      if (value === null || seen.has(`${kind}:${value}`)) continue;
      seen.add(`${kind}:${value}`);
      pairs.push({ kind, value });
    }
  }
  for (let i = 0; i < pairs.length; i += size) {
    const batch = pairs.slice(i, i + size);
    const { data, error } = await rpc({ p_kinds: batch.map((p) => p.kind), p_values: batch.map((p) => p.value) });
    if (error) throw new Error(`dnc_digests : ${error.message}`);
    if (!Array.isArray(data)) throw new Error("dnc_digests : réponse inattendue");
    for (const row of data as unknown[]) {
      const r = row as { kind?: unknown; value?: unknown; digest?: unknown } | null;
      if (!r || typeof r.kind !== "string" || typeof r.value !== "string" || typeof r.digest !== "string" || !HEX64.test(r.digest) || !KINDS.includes(r.kind as DncKind)) {
        throw new Error("dnc_digests : ligne inattendue");
      }
      table[r.kind as DncKind].set(r.value, r.digest);
    }
  }
  return table;
}
