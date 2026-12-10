import type { Metadata } from "next";

import { BudgetForm } from "@/components/finances/budget-form";
import { AgentBreakdown } from "@/components/finances/agent-breakdown";
import { FinancesChart } from "@/components/finances/finances-chart";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { pageTitle } from "@/lib/brand";
import { requireAdmin } from "@/lib/auth";
import { budgetLevel, budgetLevelLabel, formatUsd2 } from "@/lib/budget";
import { getBudget } from "@/lib/budget-server";
import { getFinances } from "@/lib/game";

const LEVEL_STYLE = {
  ok: { bar: "bg-emerald-500", text: "text-emerald-700 dark:text-emerald-400" },
  attention: { bar: "bg-amber-500", text: "text-amber-700 dark:text-amber-400" },
  alert: { bar: "bg-orange-600", text: "text-orange-700 dark:text-orange-400" },
  reached: { bar: "bg-red-600", text: "text-red-700 dark:text-red-400" },
} as const;

export async function generateMetadata(): Promise<Metadata> {
  await requireAdmin();
  return { title: pageTitle("Finances") };
}

function formatUsd(amount: number | null): string {
  if (amount === null) return "—";
  return `${amount.toLocaleString("fr-FR", {
    minimumFractionDigits: 3,
    maximumFractionDigits: 3,
  })} $`;
}

export default async function FinancesPage() {
  await requireAdmin();
  const [finances, budget] = await Promise.all([getFinances(), getBudget()]);

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4">
      <div>
        <h1 className="font-heading text-2xl font-bold tracking-tight">Finances</h1>
        <p className="text-xs text-muted-foreground mt-0.5">
          Suivi des coûts d&apos;acquisition, de génération et de fonctionnement des agents
        </p>
      </div>


      <Card>
        <CardHeader>
          <CardTitle className="font-heading text-lg">Budget du mois</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {budget ? (
            <>
              <div className="space-y-2">
                <p className="text-sm">
                  <span className="font-bold">{formatUsd2(budget.spent_month_usd)}</span> dépensés sur{" "}
                  <span className="font-bold">{formatUsd2(budget.monthly_budget_usd)}</span> ({budget.month_percent} %)
                </p>
                <div
                  role="meter"
                  aria-label="Budget du mois consommé"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.min(100, budget.month_percent)}
                  aria-valuetext={`${budget.month_percent} % du budget mensuel`}
                  className="h-3 w-full overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className={`h-full ${LEVEL_STYLE[budgetLevel(budget.month_percent)].bar}`}
                    style={{ width: `${Math.min(100, budget.month_percent)}%` }}
                  />
                </div>
                <p className={`text-sm font-semibold ${LEVEL_STYLE[budgetLevel(budget.month_percent)].text}`}>
                  État : {budgetLevelLabel(budget.month_percent)}
                </p>
                <p className="text-sm text-muted-foreground">
                  Budget du jour restant : {formatUsd2(Math.max(0, budget.remaining_usd))} sur {formatUsd2(budget.budget_usd)}
                </p>
                {budget.block_at_limit ? (
                  <p className="text-sm text-muted-foreground">Nouvelles missions bloquées à 100 %</p>
                ) : null}
              </div>
              <BudgetForm monthlyBudgetUsd={budget.monthly_budget_usd} blockAtLimit={budget.block_at_limit} />
              <p className="text-xs text-muted-foreground">
                En $, coût réel + coût réservé des missions en cours ; les appels lancés hors du QG ne sont pas comptés.
              </p>
            </>
          ) : (
            <p role="status" className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
              Backend injoignable : budget indisponible.
            </p>
          )}
        </CardContent>
      </Card>

      {/* 4 tuiles chiffrées */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="font-heading text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Aujourd&apos;hui
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="font-sans text-2xl font-bold tracking-tight text-foreground">
              {formatUsd(finances.todayUsd)}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="font-heading text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Ce mois-ci
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="font-sans text-2xl font-bold tracking-tight text-foreground">
              {formatUsd(finances.monthUsd)}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="font-heading text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Coût par prospect
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="font-sans text-2xl font-bold tracking-tight text-foreground">
              {formatUsd(finances.costPerProspect)}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="font-heading text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Coût par site
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="font-sans text-2xl font-bold tracking-tight text-foreground">
              {formatUsd(finances.costPerSite)}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Graphique des dépenses sur 30 jours */}
      <Card>
        <CardHeader>
          <CardTitle className="font-heading text-lg">Dépenses des 30 derniers jours</CardTitle>
        </CardHeader>
        <CardContent>
          <FinancesChart days={finances.days} byAgent={finances.byAgent} />
        </CardContent>
      </Card>

      {/* Répartition par agent */}
      <Card>
        <CardHeader>
          <CardTitle className="font-heading text-lg">Répartition par agent</CardTitle>
        </CardHeader>
        <CardContent>
          <AgentBreakdown byAgent={finances.byAgent} />
        </CardContent>
      </Card>

      {/* Note discrète */}
      <p className="text-center text-xs text-muted-foreground">
        Calculé sur les missions et discussions lancées depuis le QG (coût réel ; coût réservé pour
        les missions en cours).
      </p>
    </main>
  );
}
