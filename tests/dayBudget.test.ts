import assert from "node:assert/strict";
import test from "node:test";
import { buildBackup, validateBackup } from "../src/backup.js";
import { currentMonthSpan, dayTypeInfo, overridesAfterPick, resolvePlans } from "../src/budgetLogic.js";
import type { BudgetSettings } from "../src/budgetLogic.js";
import { defaultSettings } from "../src/constants.js";
import { budgetForRange, cycleSequence, dayAmountOn, dayTypeOf, defaultByWeekday, defaultDayTypes, ruleAt, withPlan } from "../src/dayBudgetLogic.js";
import type { DayBudgetEnv } from "../src/dayBudgetLogic.js";
import type { BudgetPlanEntry, BudgetRule } from "../src/types.js";
import { sampleData, viaJson } from "./fixtures.js";

// 架空の金額だけを使う。区切りは暦月（1日〜末日）にして数えやすくする
const periodOf = (date: string) => ({ start: `${date.slice(0, 7)}-01`, end: `${date.slice(0, 7)}-${new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 0)).getUTCDate()}` });
const env = (plans: BudgetPlanEntry[], overrides?: Record<string, string>): DayBudgetEnv => ({ plans, overrides, periodOf });
const types = [
  { id: "work", name: "仕事日", amount: 1000 },
  { id: "off", name: "休日", amount: 3000 },
];
const weekdayRule: BudgetRule = { kind: "dayTypes", types, pattern: { kind: "weekday", byWeekday: defaultByWeekday(), holidayType: "off" } };

test("ruleAt：from <= 日付 のうち一番新しい項目。なければ null（その日は0）", () => {
  const plans: BudgetPlanEntry[] = [
    { from: "2026-11-01", rule: { kind: "perDay", amount: 100 } },
    { from: "2026-12-01", rule: { kind: "perDay", amount: 200 } },
  ];
  assert.equal(ruleAt(plans, "2026-10-31"), null);
  assert.deepEqual(ruleAt(plans, "2026-11-30"), plans[0].rule);
  assert.deepEqual(ruleAt(plans, "2026-12-01"), plans[1].rule);
  assert.equal(dayAmountOn(env(plans), "2026-10-31"), 0);
});

test("1日の額：週の予算＝額×7", () => {
  const e = env([{ from: "2026-01-01", rule: { kind: "perDay", amount: 2500 } }]);
  assert.equal(dayAmountOn(e, "2026-11-04"), 2500);
  assert.equal(budgetForRange(e, { start: "2026-11-02", end: "2026-11-08" }), 17500);
});

test("日の種類（曜日）：月〜金＝仕事日、土日＝休日、祝日は休日。2026-11-23（月）は勤労感謝の日", () => {
  assert.equal(dayTypeOf(weekdayRule, undefined, "2026-11-20"), "work"); // 金
  assert.equal(dayTypeOf(weekdayRule, undefined, "2026-11-21"), "off"); // 土
  assert.equal(dayTypeOf(weekdayRule, undefined, "2026-11-22"), "off"); // 日
  assert.equal(dayTypeOf(weekdayRule, undefined, "2026-11-23"), "off"); // 月・祝日
  const noHoliday: BudgetRule = { ...weekdayRule, pattern: { kind: "weekday", byWeekday: defaultByWeekday() } };
  assert.equal(dayTypeOf(noHoliday, undefined, "2026-11-23"), "work"); // 祝日の指定がなければ曜日どおり
  assert.equal(dayTypeOf({ kind: "perDay", amount: 1 }, undefined, "2026-11-23"), null);
  // 週 11/16(月)〜11/22(日)＝仕事5日＋休日2日
  assert.equal(budgetForRange(env([{ from: "2026-01-01", rule: weekdayRule }]), { start: "2026-11-16", end: "2026-11-22" }), 1000 * 5 + 3000 * 2);
});

test("日の種類（周期）：始まりの日からの日数 mod 長さ。始まりより前の日も負の剰余で正しく回す", () => {
  const rule: BudgetRule = { kind: "dayTypes", types, pattern: { kind: "cycle", start: "2026-11-10", sequence: cycleSequence(4, 2) } };
  const seq = (d: string) => dayTypeOf(rule, undefined, d);
  assert.equal(seq("2026-11-10"), "work");
  assert.equal(seq("2026-11-13"), "work");
  assert.equal(seq("2026-11-14"), "off");
  assert.equal(seq("2026-11-15"), "off");
  assert.equal(seq("2026-11-16"), "work");
  // 始まりより前：11/9 は周期の最後（休日）、11/8 もその前の休日、11/7 は仕事日
  assert.equal(seq("2026-11-09"), "off");
  assert.equal(seq("2026-11-08"), "off");
  assert.equal(seq("2026-11-07"), "work");
  assert.equal(seq("2026-01-01"), seq("2026-01-07"), "6日ごとに同じ並び");
  assert.equal(dayTypeOf({ kind: "dayTypes", types, pattern: { kind: "cycle", start: "2026-11-10", sequence: [] } }, undefined, "2026-11-10"), null);
});

test("上書き：シフト・有休・休日出勤の付け替え。上書きがあればそれ。種類が見つからなければ0", () => {
  const e = env([{ from: "2026-01-01", rule: weekdayRule }], { "2026-11-18": "off", "2026-11-22": "work", "2026-11-19": "none" });
  assert.equal(dayAmountOn(e, "2026-11-18"), 3000); // 水を休日に
  assert.equal(dayAmountOn(e, "2026-11-22"), 1000); // 日を仕事日に（休日出勤）
  assert.equal(dayAmountOn(e, "2026-11-19"), 0);
});

test("区切りの合計：区切りの合計がちょうど A。割り切れなくても1円もずれない", () => {
  for (const a of [100000, 99999, 1, 31, 123457]) {
    const e = env([{ from: "2026-01-01", rule: { kind: "monthTotal", amount: a } }]);
    assert.equal(budgetForRange(e, { start: "2026-11-01", end: "2026-11-30" }), a);
    assert.equal(budgetForRange(e, { start: "2026-02-01", end: "2026-02-28" }), a);
    for (let d = 1; d <= 30; d++) assert.ok(dayAmountOn(e, `2026-11-${String(d).padStart(2, "0")}`) >= 0);
  }
  // 割り切れる例：30,000円÷30日＝1日1,000円
  assert.equal(dayAmountOn(env([{ from: "2026-01-01", rule: { kind: "monthTotal", amount: 30000 } }]), "2026-11-15"), 1000);
});

test("plans の切り替え：変えた日より前の日の額は変わらない。同じ from は置き換え、後ろの項目は消す", () => {
  const a: BudgetPlanEntry = { from: "2026-11-01", rule: { kind: "perDay", amount: 1000 } };
  const before = [0, 1, 2, 3].map((i) => dayAmountOn(env([a]), `2026-11-0${i + 1}`));
  const b: BudgetPlanEntry = { from: "2026-11-10", rule: { kind: "perDay", amount: 2000 } };
  const plans = withPlan([a], b);
  assert.deepEqual([0, 1, 2, 3].map((i) => dayAmountOn(env(plans), `2026-11-0${i + 1}`)), before);
  assert.equal(dayAmountOn(env(plans), "2026-11-09"), 1000);
  assert.equal(dayAmountOn(env(plans), "2026-11-10"), 2000);
  // 同じ from は置き換え
  assert.equal(withPlan(plans, { from: "2026-11-10", rule: { kind: "perDay", amount: 5 } }).length, 2);
  // 手前の日から入れ直すと、後ろの項目は消える
  assert.deepEqual(withPlan(plans, { from: "2026-11-05", rule: { kind: "perDay", amount: 7 } }).map((p) => p.from), ["2026-11-01", "2026-11-05"]);
});

test("旧設定（manual＋monthlyBudget、plans なし）は区切りの合計として今の区切りから動く。plans があればそちらが優先", () => {
  const base: BudgetSettings = { payday: 25, paydayHolidayShift: "before", defenseFund: 0, budgetMonthBoundary: "calendar", budgetMode: "manual", monthlyBudget: 60000 };
  const plans = resolvePlans(base);
  assert.equal(plans.length, 1);
  assert.equal(budgetForRange({ plans, periodOf: (d) => currentMonthSpan(base, d) }, { start: "2026-11-01", end: "2026-11-30" }), 60000);
  assert.equal(resolvePlans({ ...base, budgetMode: "auto" }).length, 0);
  assert.equal(resolvePlans({ ...base, monthlyBudget: null }).length, 0);
  const own: BudgetPlanEntry[] = [{ from: "2026-11-01", rule: { kind: "perDay", amount: 10 } }];
  assert.deepEqual(resolvePlans({ ...base, budgetPlans: own }), own);
});

test("日の種類の付け替え：元と同じ種類を選ぶと上書きを消す。元に戻す＝null", () => {
  const s: BudgetSettings = { payday: 25, paydayHolidayShift: "before", defenseFund: 0, budgetMonthBoundary: "calendar", budgetMode: "manual", monthlyBudget: null, budgetPlans: [{ from: "2026-01-01", rule: weekdayRule }] };
  const info = dayTypeInfo(s, "2026-11-18")!; // 水
  assert.equal(info.typeId, "work");
  assert.equal(info.overridden, false);
  const set = overridesAfterPick(s, "2026-11-18", "off");
  assert.deepEqual(set, { "2026-11-18": "off" });
  const s2 = { ...s, dayTypeOverrides: set };
  assert.equal(dayTypeInfo(s2, "2026-11-18")?.typeId, "off");
  assert.equal(dayTypeInfo(s2, "2026-11-18")?.overridden, true);
  assert.deepEqual(overridesAfterPick(s2, "2026-11-18", null), {});
  assert.deepEqual(overridesAfterPick(s2, "2026-11-18", "work"), {});
  assert.equal(dayTypeInfo({ ...s, budgetPlans: [{ from: "2026-01-01", rule: { kind: "perDay", amount: 1 } }] }, "2026-11-18"), null);
  assert.equal(defaultDayTypes().length, 2);
});

// ---- バックアップ ----

test("バックアップ：新しい設定項目（budgetPlans・dayTypeOverrides）と daily の記録を読める。古いファイル（項目なし）も読める", () => {
  const settings = { ...defaultSettings(), budgetMode: "manual" as const, budgetPlans: [{ from: "2026-11-01", rule: weekdayRule }, { from: "2026-12-01", rule: { kind: "monthTotal" as const, amount: 50000 } }], dayTypeOverrides: { "2026-11-18": "off" } };
  const data = sampleData();
  data.budgetSnapshots = [{ id: "b1", createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", deletedAt: null, period: "week", start: "2026-11-02", end: "2026-11-08", amount: 14000, basis: { mode: "daily", days: 7 } }];
  const r = validateBackup(viaJson(buildBackup(data, settings, "2026-11-30T00:00:00.000Z")));
  assert.equal(r.ok, true);
  assert.deepEqual(r.ok && r.backup.settings.budgetPlans, settings.budgetPlans);
  const old = viaJson(buildBackup(sampleData(), defaultSettings(), "2026-11-30T00:00:00.000Z"));
  assert.equal(validateBackup(old).ok, true);
});

test("バックアップ：予算の決め方の形が違えばエラー", () => {
  const make = (patch: Record<string, unknown>) => {
    const b = viaJson(buildBackup(sampleData(), defaultSettings(), "2026-11-30T00:00:00.000Z")) as unknown as { settings: Record<string, unknown> };
    Object.assign(b.settings, patch);
    return validateBackup(b);
  };
  const reason = (r: ReturnType<typeof validateBackup>) => (r.ok ? "" : r.reason);
  assert.match(reason(make({ budgetPlans: "x" })), /budgetPlans/);
  assert.match(reason(make({ budgetPlans: [{ from: "x", rule: { kind: "perDay", amount: 1 } }] })), /from/);
  assert.match(reason(make({ budgetPlans: [{ from: "2026-11-01", rule: { kind: "other" } }] })), /kind/);
  assert.match(reason(make({ budgetPlans: [{ from: "2026-11-01", rule: { kind: "perDay", amount: 1.5 } }] })), /amount/);
  assert.match(reason(make({ budgetPlans: [{ from: "2026-11-01", rule: { kind: "dayTypes", types, pattern: { kind: "weekday", byWeekday: ["work"] } } }] })), /byWeekday/);
  assert.match(reason(make({ budgetPlans: [{ from: "2026-11-01", rule: { kind: "dayTypes", types, pattern: { kind: "cycle", start: "2026-11-01", sequence: ["zzz"] } } }] })), /sequence/);
  assert.match(reason(make({ dayTypeOverrides: { "2026-13-40": "off" } })), /dayTypeOverrides/);
  assert.match(reason(make({ dayTypeOverrides: { "2026-11-01": "" } })), /dayTypeOverrides/);
  assert.equal(make({ budgetPlans: [], dayTypeOverrides: {} }).ok, true);
});
