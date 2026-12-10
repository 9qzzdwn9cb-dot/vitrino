import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  formatCostUsd,
  formatNextRun,
  formatRunDate,
  MAX_TARGETS,
  RUN_KIND_LABEL,
  runStatusLabel,
  runTargetLabel,
  type AutopilotState,
} from "@/lib/autopilot";
import { AUTOPILOT_UNAVAILABLE } from "@/lib/autopilot-server";

import { AutopilotAddTarget, AutopilotRunNow, AutopilotSettingsForm, AutopilotTargetRow } from "./autopilot-forms";

const dayFr = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeZone: "Europe/Paris" });

export function AutopilotCard({ state }: { state: AutopilotState | null }) {
  if (!state) {
    return (
      <Card>
        <CardHeader><CardTitle className="font-heading text-lg">Autopilote</CardTitle></CardHeader>
        <CardContent><p role="status" className="text-sm text-muted-foreground">{AUTOPILOT_UNAVAILABLE}</p></CardContent>
      </Card>
    );
  }
  const { settings, targets, runs } = state;
  const next = formatNextRun(state.nextRunAt, settings.enabled);
  const formKey = JSON.stringify(settings);

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="font-heading text-lg">Autopilote</CardTitle>
          <Badge variant={settings.enabled ? "default" : "secondary"}>{settings.enabled ? "Activé" : "Désactivé"}</Badge>
        </div>
        <p className="text-sm">
          <span className="text-muted-foreground">Prochain lancement : </span>
          <span className="font-medium">{next ?? "date illisible"}</span>
        </p>
      </CardHeader>
      <CardContent className="space-y-6">
        <AutopilotSettingsForm key={formKey} settings={settings} />

        <section className="space-y-3" aria-labelledby="autopilot-targets">
          <h3 id="autopilot-targets" className="text-sm font-semibold">Cibles ({targets.length}/{MAX_TARGETS})</h3>
          {targets.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucune cible : l&apos;Autopilote n&apos;a rien à chasser.</p>
          ) : (
            <ul className="space-y-2">
              {targets.map((t) => (
                <li key={`${t.id}-${t.enabled}-${t.maxPlaces}-${t.generate}`}>
                  <AutopilotTargetRow target={t} />
                  <p className="mt-1 px-1 text-[11px] text-muted-foreground">
                    Dernière chasse : {t.lastRunAt && !Number.isNaN(new Date(t.lastRunAt).getTime()) ? dayFr.format(new Date(t.lastRunAt)) : "jamais"}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <AutopilotAddTarget count={targets.length} />
        </section>

        <AutopilotRunNow enabled={settings.enabled} />

        <section className="space-y-2" aria-labelledby="autopilot-journal">
          <h3 id="autopilot-journal" className="text-sm font-semibold">Journal (14 derniers lancements)</h3>
          {runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aucun lancement pour l&apos;instant.</p>
          ) : (
            <ul className="divide-y rounded-lg border text-sm">
              {runs.slice(0, 14).map((r) => {
                const target = runTargetLabel(r);
                return (
                  <li key={r.id} className="space-y-0.5 p-2">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="tabular-nums text-muted-foreground">{formatRunDate(r.createdAt)}</span>
                      <span className="font-medium">{RUN_KIND_LABEL[r.kind]}</span>
                      <Badge variant={r.status === "FAILED" ? "destructive" : "secondary"} className="text-xs">{runStatusLabel(r.status)}</Badge>
                      <span className="ml-auto tabular-nums">{formatCostUsd(r.costUsd)}</span>
                    </div>
                    {target && <p className="text-xs text-muted-foreground">{target}</p>}
                    {r.error && <p className="text-xs text-destructive">{r.error}</p>}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </CardContent>
    </Card>
  );
}
