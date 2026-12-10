import { CopyButton } from "@/components/crm/copy-button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { ObjectionReply } from "@/lib/objections";

/** Réponses toutes prêtes aux objections d'un prospect (texte construit par le code, à copier). */
export function ObjectionsCard({ businessId, replies, followUpsAvailable }: { businessId: string; replies: ObjectionReply[]; followUpsAvailable: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Réponses aux objections</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {replies.map((r) => (
            <li key={r.id} className="space-y-2 py-3 first:pt-0 last:pb-0">
              <h3 className="text-sm font-medium">« {r.objection} »</h3>
              <p className="text-sm">{r.reply}</p>
              <div className="flex flex-wrap items-center gap-3">
                <CopyButton text={r.reply} />
                {r.id === "reflechir" && followUpsAvailable && (
                  // Rechargement complet : l'onglet actif est un état client, lu seulement au chargement.
                  <a
                    href={`/commerces/${businessId}?onglet=relances`}
                    className="rounded-sm text-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  >
                    Programmer une relance
                  </a>
                )}
              </div>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
