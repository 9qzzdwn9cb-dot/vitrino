"use client";

import { useId, useState } from "react";
import { Table as TableIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

const AGENT_ORDER = ["HUNTER", "COPYWRITER", "OUTREACH", "CONCIERGE"] as const;
type AgentName = (typeof AGENT_ORDER)[number];

const AGENT_THEME: Record<AgentName, { color: string; label: string }> = {
  HUNTER: { color: "#d97706", label: "Hunter" },
  COPYWRITER: { color: "#8b5cf6", label: "Copywriter" },
  OUTREACH: { color: "#059669", label: "Outreach" },
  CONCIERGE: { color: "#3b82f6", label: "Concierge" },
};

export type DailyCost = { date: string } & Record<AgentName, number>;

interface FinancesChartProps {
  days: DailyCost[];
  byAgent: Record<AgentName, number>;
}

export function FinancesChart({ days, byAgent }: FinancesChartProps) {
  const chartId = useId();
  const [showTable, setShowTable] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const total30d = AGENT_ORDER.reduce((sum, a) => sum + (byAgent[a] ?? 0), 0);

  if (total30d === 0) {
    return (
      <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border p-6 text-center text-muted-foreground">
        <p className="text-sm font-medium text-foreground">Aucune dépense sur les 30 derniers jours</p>
        <p className="mt-1 text-xs">
          Les coûts apparaîtront ici dès le lancement de premières expéditions ou discussions.
        </p>
      </div>
    );
  }

  // Dimensions SVG
  const width = 800;
  const height = 300;
  const marginLeft = 65;
  const marginRight = 20;
  const marginTop = 20;
  const marginBottom = 40;

  const plotWidth = width - marginLeft - marginRight;
  const plotHeight = height - marginTop - marginBottom;

  const dayTotals = days.map((d) => AGENT_ORDER.reduce((sum, a) => sum + (d[a] ?? 0), 0));
  const maxDayVal = Math.max(...dayTotals, 0.01);

  // Échelle Y arrondie propre
  let yMax = 0.05;
  if (maxDayVal > 1.0) yMax = Math.ceil(maxDayVal * 2) / 2;
  else if (maxDayVal > 0.5) yMax = 1.0;
  else if (maxDayVal > 0.2) yMax = 0.5;
  else if (maxDayVal > 0.1) yMax = 0.2;
  else if (maxDayVal > 0.05) yMax = 0.1;

  // Graduations exactes (quarts de yMax, qui est toujours une valeur ronde).
  const yTicks = [0, yMax / 4, yMax / 2, (3 * yMax) / 4, yMax];

  const nDays = days.length;
  const slotWidth = plotWidth / nDays;
  const barWidth = Math.max(8, Math.min(18, slotWidth * 0.65));
  const barOffset = (slotWidth - barWidth) / 2;

  const activeDay = activeIndex !== null ? days[activeIndex] : null;
  const activeDayTotal = activeIndex !== null ? dayTotals[activeIndex] : null;

  return (
    <div className="space-y-4">
      {/* Légende AU-DESSUS + bouton Voir le tableau */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          {AGENT_ORDER.map((agent) => (
            <div key={agent} className="flex items-center gap-1.5">
              <span
                className="size-2.5 rounded-full shrink-0"
                style={{ backgroundColor: AGENT_THEME[agent].color }}
              />
              <span className="font-medium text-foreground">{AGENT_THEME[agent].label}</span>
              <span className="text-muted-foreground font-sans">
                {(byAgent[agent] ?? 0).toLocaleString("fr-FR", {
                  minimumFractionDigits: 3,
                  maximumFractionDigits: 3,
                })}{" "}
                $
              </span>
            </div>
          ))}
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowTable(!showTable)}
          className="text-xs h-8"
          aria-expanded={showTable}
        >
          <TableIcon className="size-3.5 mr-1.5" />
          {showTable ? "Voir le graphique" : "Voir le tableau"}
        </Button>
      </div>

      {showTable ? (
        /* Tableau accessible */
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-left text-xs">
            <caption className="sr-only">Détail des dépenses par jour et par agent</caption>
            <thead className="bg-muted/50 border-b border-border">
              <tr>
                <th scope="col" className="p-2.5 font-medium">
                  Date
                </th>
                {AGENT_ORDER.map((agent) => (
                  <th key={agent} scope="col" className="p-2.5 font-medium text-right">
                    {AGENT_THEME[agent].label}
                  </th>
                ))}
                <th scope="col" className="p-2.5 font-medium text-right font-semibold">
                  Total
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/40 font-mono">
              {days.map((d) => {
                const dayTotal = AGENT_ORDER.reduce((sum, a) => sum + (d[a] ?? 0), 0);
                return (
                  <tr key={d.date} className="hover:bg-muted/20">
                    <td className="p-2.5 text-foreground">{d.date}</td>
                    {AGENT_ORDER.map((agent) => (
                      <td key={agent} className="p-2.5 text-right text-muted-foreground">
                        {(d[agent] ?? 0).toLocaleString("fr-FR", {
                          minimumFractionDigits: 3,
                          maximumFractionDigits: 3,
                        })}{" "}
                        $
                      </td>
                    ))}
                    <td className="p-2.5 text-right font-semibold text-foreground">
                      {dayTotal.toLocaleString("fr-FR", {
                        minimumFractionDigits: 3,
                        maximumFractionDigits: 3,
                      })}{" "}
                      $
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        /* Graphique SVG */
        <div className="relative">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto select-none"
            role="img"
            aria-label="Graphique des dépenses quotidiennes des agents sur 30 jours"
          >
            <defs>
              {days.map((_, i) => {
                const totalH = (dayTotals[i] / yMax) * plotHeight;
                if (totalH <= 0) return null;
                const xBar = marginLeft + i * slotWidth + barOffset;
                const yTop = marginTop + plotHeight - totalH;
                return (
                  <clipPath key={`clip-${i}`} id={`${chartId}-clip-${i}`}>
                    <rect x={xBar} y={yTop} width={barWidth} height={totalH} rx={4} ry={4} />
                  </clipPath>
                );
              })}
            </defs>

            {/* Lignes de grille horizontales discrètes (couleur border) */}
            {yTicks.map((tickVal, idx) => {
              const y = marginTop + plotHeight - (tickVal / yMax) * plotHeight;
              return (
                <g key={idx}>
                  <line
                    x1={marginLeft}
                    y1={y}
                    x2={marginLeft + plotWidth}
                    y2={y}
                    stroke="var(--border)"
                    strokeWidth="1"
                    strokeDasharray={idx === 0 ? "none" : "3 3"}
                  />
                  <text
                    x={marginLeft - 8}
                    y={y + 3}
                    textAnchor="end"
                    fontSize="10"
                    className="fill-muted-foreground font-sans"
                  >
                    {tickVal.toLocaleString("fr-FR", {
                      minimumFractionDigits: 3,
                      maximumFractionDigits: 3,
                    })}{" "}
                    $
                  </text>
                </g>
              );
            })}

            {/* Colonne de survol active */}
            {activeIndex !== null && (
              <rect
                x={marginLeft + activeIndex * slotWidth}
                y={marginTop}
                width={slotWidth}
                height={plotHeight}
                className="fill-foreground/5 pointer-events-none"
                rx={2}
              />
            )}

            {/* Barres empilées */}
            {days.map((day, i) => {
              const dayTotal = dayTotals[i];
              if (dayTotal <= 0) return null;

              const xBar = marginLeft + i * slotWidth + barOffset;
              let currentY = marginTop + plotHeight;

              return (
                <g key={day.date} clipPath={`url(#${chartId}-clip-${i})`}>
                  {AGENT_ORDER.map((agent) => {
                    const cost = day[agent] ?? 0;
                    if (cost <= 0) return null;
                    const segHeight = (cost / yMax) * plotHeight;
                    const segY = currentY - segHeight;
                    currentY = segY;

                    return (
                      <rect
                        key={agent}
                        x={xBar}
                        y={segY}
                        width={barWidth}
                        height={segHeight}
                        fill={AGENT_THEME[agent].color}
                        stroke="var(--card)"
                        strokeWidth={2}
                      />
                    );
                  })}
                </g>
              );
            })}

            {/* Étiquettes X tous les 5 jours (jj/mm) */}
            {days.map((day, i) => {
              if (i % 5 !== 0 && i !== nDays - 1) return null;
              const xPos = marginLeft + i * slotWidth + slotWidth / 2;
              const dateParts = day.date.split("-");
              const label = `${dateParts[2]}/${dateParts[1]}`;

              return (
                <text
                  key={`label-${day.date}`}
                  x={xPos}
                  y={marginTop + plotHeight + 20}
                  textAnchor="middle"
                  fontSize="10"
                  className="fill-muted-foreground font-sans"
                >
                  {label}
                </text>
              );
            })}

            {/* Zones de survol / focus interactives (plus larges que la barre) */}
            {days.map((day, i) => {
              const xSlot = marginLeft + i * slotWidth;
              const dayTotal = dayTotals[i];
              return (
                <rect
                  key={`hit-${day.date}`}
                  x={xSlot}
                  y={marginTop}
                  width={slotWidth}
                  height={plotHeight + 25}
                  fill="transparent"
                  className="cursor-pointer outline-none focus-visible:stroke-[var(--ring)] focus-visible:stroke-2"
                  tabIndex={0}
                  onMouseEnter={() => setActiveIndex(i)}
                  onFocus={() => setActiveIndex(i)}
                  onMouseLeave={() => setActiveIndex(null)}
                  onBlur={() => setActiveIndex(null)}
                  aria-label={`${day.date} : ${dayTotal.toFixed(3)} $`}
                />
              );
            })}
          </svg>

          {/* Infobulle au survol/focus */}
          {activeDay && activeDayTotal !== null && (
            <div
              className="pointer-events-none absolute top-2 rounded-lg border border-border bg-popover/95 p-2.5 text-xs text-popover-foreground shadow-lg backdrop-blur"
              style={{
                left: `${Math.min(
                  Math.max(
                    12,
                    ((marginLeft + (activeIndex! + 0.5) * slotWidth) / width) * 100 - 15,
                  ),
                  70,
                )}%`,
              }}
            >
              <p className="font-semibold text-foreground pb-1 border-b border-border/50">
                {activeDay.date}
              </p>
              <div className="mt-1.5 space-y-1">
                {AGENT_ORDER.filter((a) => (activeDay[a] ?? 0) > 0).map((agent) => (
                  <div key={agent} className="flex items-center justify-between gap-3 text-[11px]">
                    <span className="flex items-center gap-1.5">
                      <span
                        className="size-2 rounded-full shrink-0"
                        style={{ backgroundColor: AGENT_THEME[agent].color }}
                      />
                      <span>{AGENT_THEME[agent].label}</span>
                    </span>
                    <span className="font-mono text-muted-foreground">
                      {(activeDay[agent] ?? 0).toFixed(3)} $
                    </span>
                  </div>
                ))}
              </div>
              <div className="mt-1.5 pt-1.5 border-t border-border/50 flex items-center justify-between gap-3 font-semibold text-foreground text-[11px]">
                <span>Total</span>
                <span className="font-mono">{activeDayTotal.toFixed(3)} $</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
