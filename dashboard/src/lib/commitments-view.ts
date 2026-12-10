import { canCancel, formatRemaining, isLate, KIND_LABELS, type CommitmentItem } from "./commitments.ts";

const FMT = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Paris" });

/** Lignes d'affichage (chaînes prêtes, calculées côté serveur pour éviter tout écart d'hydratation). */
export function toRows(items: CommitmentItem[], now: Date, withSubject: boolean) {
  return items.map((i) => ({
    id: i.id,
    businessId: i.businessId,
    title: KIND_LABELS[i.kind],
    subject: withSubject ? (i.businessName ?? null) : null,
    receivedLabel: FMT.format(new Date(i.receivedAt)),
    dueLabel: FMT.format(new Date(i.dueAt)),
    remaining: formatRemaining(i.dueAt, now),
    late: isLate(i, now),
    doneLabel: i.doneAt ? FMT.format(new Date(i.doneAt)) : null,
    note: i.note,
    cancellable: canCancel(i, now),
  }));
}
