import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { relativeTime } from "@/components/today/format";
import type { DemoVisits } from "@/lib/today";

export function DemoVisitsTable({ demos, now }: { demos: DemoVisits[]; now: Date }) {
  if (demos.length === 0) {
    return <p className="text-sm text-muted-foreground">Aucune visite enregistrée pour l’instant.</p>;
  }
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full min-w-[30rem] text-left text-sm">
        <caption className="sr-only">Visites des démos par commerce</caption>
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">Commerce</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">7 j</th>
            <th scope="col" className="px-3 py-2 text-right font-medium">30 j</th>
            <th scope="col" className="px-3 py-2 font-medium">Dernière visite</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {demos.map((d) => (
            <tr key={d.businessId}>
              <th scope="row" className="px-3 py-2 font-medium">
                <Link href={`/commerces/${d.businessId}`} className="hover:underline">{d.name}</Link>
                {d.afterSms && <Badge variant="secondary" className="ml-2">après le SMS</Badge>}
              </th>
              <td className="px-3 py-2 text-right tabular-nums">{d.visits7d}</td>
              <td className="px-3 py-2 text-right tabular-nums">{d.visits30d}</td>
              <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{relativeTime(d.lastAt, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
