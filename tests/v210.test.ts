// v2.1.0：予約した予算の変更（帯・取り消す）と、変わった当日だけの1行（すべて架空データ）
import assert from "node:assert/strict";
import test from "node:test";
import { budgetChangedTodayText, budgetRuleText, upcomingBudgetPlan, upcomingBudgetText, withoutUpcomingPlans } from "../src/budgetLogic.js";
import type { BudgetSettings } from "../src/budgetLogic.js";
import { defaultSettings } from "../src/constants.js";
import type { BudgetPlanEntry } from "../src/types.js";

const plans: BudgetPlanEntry[] = [
  { from: "2026-11-25", rule: { kind: "perDay", amount: 1000 } },
  { from: "2026-12-25", rule: { kind: "perDay", amount: 1500 } },
];
const manual = (p: BudgetPlanEntry[]): BudgetSettings => ({ ...defaultSettings(), budgetMode: "manual", budgetPlans: p });

test("決め方の言葉", () => {
  assert.equal(budgetRuleText({ kind: "monthTotal", amount: 60000 }), "区切りの合計 60,000円");
  assert.equal(budgetRuleText({ kind: "perDay", amount: 1500 }), "1日 1,500円");
  const r = budgetRuleText({ kind: "dayTypes", types: [{ id: "w", name: "仕事日", amount: 1000 }, { id: "o", name: "休日", amount: 3000 }, { id: "z", name: "旅行", amount: 0 }], pattern: { kind: "weekday", byWeekday: ["w", "w", "w", "w", "w", "o", "o"] } });
  assert.equal(r, "日の種類ごと（仕事日 1,000円・休日 3,000円）");
});

test("予約した変更：明日以降に始まるものだけ。自動のときは出さない", () => {
  const s = manual(plans);
  assert.equal(upcomingBudgetPlan(s, "2026-12-06")?.from, "2026-12-25");
  assert.equal(upcomingBudgetText(upcomingBudgetPlan(s, "2026-12-06")!), "12/25(金)から、1日 1,500円 に変わります");
  assert.equal(upcomingBudgetPlan(s, "2026-12-25"), null, "始まった日はもう予約ではない");
  assert.equal(upcomingBudgetPlan({ ...s, budgetMode: "auto" }, "2026-12-06"), null);
});

test("取り消す：明日以降の項目だけ消し、今に効いている決め方は残す", () => {
  const left = withoutUpcomingPlans(manual(plans), "2026-12-06");
  assert.deepEqual(left, [plans[0]]);
});

test("ホームの1行：変わった当日だけ。次の日・初めて決めた日は出さない", () => {
  const s = manual(plans);
  assert.equal(budgetChangedTodayText(s, "2026-12-25"), "今日から予算の決め方が変わりました（1日 1,500円）");
  assert.equal(budgetChangedTodayText(s, "2026-12-26"), null);
  assert.equal(budgetChangedTodayText(s, "2026-12-24"), null);
  assert.equal(budgetChangedTodayText(manual([plans[0]]), "2026-11-25"), null, "前の決め方が無い（初めて決めた）");
});
