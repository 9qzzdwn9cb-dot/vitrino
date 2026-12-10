import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetLevel, budgetLevelLabel, formatUsd2, parseBudget, parseUsdAmount } from "./budget.ts";

const sample = {
  budget_usd: 1,
  spent_today_usd: 0.2,
  remaining_usd: 0.8,
  monthly_budget_usd: 15,
  spent_month_usd: 3,
  month_percent: 20,
  block_at_limit: true,
  month: "2026-12",
};

test("parseBudget accepte la réponse du backend et refuse le reste", () => {
  assert.equal(parseBudget(sample)?.monthly_budget_usd, 15);
  assert.equal(parseBudget({ ...sample, month: "décembre" }), null);
  assert.equal(parseBudget({ budget_usd: 1 }), null);
  assert.equal(parseBudget(null), null);
});

test("parseUsdAmount", () => {
  assert.equal(parseUsdAmount("15"), 15);
  assert.equal(parseUsdAmount("12,50"), 12.5);
  assert.equal(parseUsdAmount(" 0,5 "), 0.5);
  assert.equal(parseUsdAmount("1000"), 1000);
  assert.equal(parseUsdAmount("0,49"), null);
  assert.equal(parseUsdAmount("0"), null);
  assert.equal(parseUsdAmount("-3"), null);
  assert.equal(parseUsdAmount("1000,01"), null);
  assert.equal(parseUsdAmount("1,234"), null);
  assert.equal(parseUsdAmount("abc"), null);
  assert.equal(parseUsdAmount(""), null);
});

test("niveaux et libellés", () => {
  assert.equal(budgetLevel(49), "ok");
  assert.equal(budgetLevel(50), "attention");
  assert.equal(budgetLevel(79), "attention");
  assert.equal(budgetLevel(80), "alert");
  assert.equal(budgetLevel(99), "alert");
  assert.equal(budgetLevel(100), "reached");
  assert.equal(budgetLevelLabel(120), "Budget atteint");
  assert.equal(budgetLevelLabel(10), "OK");
});

test("formatUsd2 : 2 décimales fr-FR", () => {
  assert.match(formatUsd2(12.5), /^12,50\s\$$/);
  assert.match(formatUsd2(0), /^0,00\s\$$/);
});
