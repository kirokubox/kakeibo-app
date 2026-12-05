import assert from "node:assert/strict";
import test from "node:test";
import {
  calcUsable,
  currentMonthSpan,
  isManualBudget,
  monthBudgetPlanPayday,
  planBudgets,
  planRecalcMonth,
  budgetOverspend,
  weekBudgetAmount,
  salaryBatchIn,
  salaryEntered,
  summarizeHome,
} from "../src/budgetLogic.js";
import type { BudgetContext, BudgetData, BudgetSettings } from "../src/budgetLogic.js";
import { backupNotice } from "../src/budgetLogic.js";
import type { BudgetSnapshot } from "../src/types.js";
import { T0, account, category, emptyData, tx } from "./fixtures.js";

// 架空のデータだけを使う。給料日25日（日曜なら前の平日）→ 区切りは 2026-10-23〜11-24
const AUTO: BudgetSettings = { payday: 25, paydayHolidayShift: "before", defenseFund: 0, budgetMonthBoundary: "payday" };
const MANUAL: BudgetSettings = { ...AUTO, budgetMode: "manual", monthlyBudget: 100000 };

function data(extra: Partial<BudgetData> = {}): BudgetData {
  const d = emptyData();
  return {
    accounts: [account("a1", { group: "bank", openingBalance: 500000 })],
    categories: d.categories,
    transactions: d.transactions,
    recurrings: d.recurrings,
    reserves: d.reserves,
    reserveMoves: d.reserveMoves,
    plannedExpenses: d.plannedExpenses,
    ...extra,
  };
}

let seq = 0;
const makeBase = () => ({ id: `new${++seq}`, createdAt: T0, updatedAt: T0, deletedAt: null });
function ctx(d: BudgetData, s: BudgetSettings, today: string, snapshots: BudgetSnapshot[] = []): BudgetContext {
  return { data: d, snapshots, settings: s, today, makeBase, nowMs: 1_800_000_000_000 };
}
function snap(id: string, period: "week" | "month", start: string, end: string, amount: number, basis: BudgetSnapshot["basis"] = {}): BudgetSnapshot {
  return { id, createdAt: T0, updatedAt: T0, deletedAt: null, period, start, end, amount, basis };
}
const salParent = category("seed:income:給与", { kind: "income" });
/** 変動費（日常タグ） */
const daily = (id: string, date: string, amount: number) => tx(id, { date, amount, tag: "daily" });

// ---- 自分で決める予算（日ごとの額。v1.5.0） ----

/** 区切り 2026-10-23〜11-24（33日）の日の額を、区切りの合計 A から割り振った値の、from〜to の合計 */
function monthTotalSum(a: number, n: number, fromIndex: number, toIndex: number): number {
  return Math.floor((a * (toIndex + 1)) / n) - Math.floor((a * fromIndex) / n);
}
const PERIOD_DAYS = 33;

test("自分で決める：予算の決め方があるときだけ有効（旧設定は金額が1円以上）", () => {
  assert.equal(isManualBudget(MANUAL), true);
  assert.equal(isManualBudget({ ...MANUAL, monthlyBudget: null }), false);
  assert.equal(isManualBudget({ ...MANUAL, monthlyBudget: 0 }), false);
  assert.equal(isManualBudget({ ...MANUAL, budgetMode: "auto" }), false);
  assert.equal(isManualBudget(AUTO), false);
  const plans: BudgetSettings = { ...AUTO, budgetMode: "manual", monthlyBudget: null, budgetPlans: [{ from: "2026-10-23", rule: { kind: "perDay", amount: 3000 } }] };
  assert.equal(isManualBudget(plans), true);
  assert.equal(isManualBudget({ ...plans, budgetMode: "auto" }), false);
});

test("週の予算＝その週の日の額の合計。使いすぎても週の予算は下がらない（毎週決め直さない）", () => {
  const week = { start: "2026-10-26", end: "2026-11-01" };
  const expected = monthTotalSum(100000, PERIOD_DAYS, 3, 9);
  const light = data({ transactions: [daily("x", "2026-10-20", 1)] });
  const heavy = data({ transactions: [daily("big", "2026-10-24", 130000)] });
  assert.equal(weekBudgetAmount(MANUAL, [], week), expected);
  // 使った額が違っても、週の予算は同じ
  const a = planBudgets(ctx(light, MANUAL, "2026-10-26")).find((b) => b.period === "week");
  const b = planBudgets(ctx(heavy, MANUAL, "2026-10-26")).find((x) => x.period === "week");
  assert.equal(a?.amount, expected);
  assert.equal(b?.amount, expected);
  // 翌週も同じ区切りの日の額（使いすぎの影響を受けない）
  assert.equal(weekBudgetAmount(MANUAL, [], { start: "2026-11-02", end: "2026-11-08" }), monthTotalSum(100000, PERIOD_DAYS, 10, 16));
});

test("使った額の数え方：変動費の分類だけ。固定費の分類・収入・区切りの前は入らない", () => {
  const d = data({
    categories: [category("cFix", { costType: "fixed" })],
    transactions: [
      daily("v1", "2026-10-24", 10000),
      tx("fixed", { date: "2026-10-24", amount: 50000, categoryId: "cFix" }), // 固定費の分類（家賃など）
      tx("inc", { type: "income", date: "2026-10-24", amount: 80000 }),
      daily("before", "2026-10-22", 40000), // 前の区切り
      daily("same", "2026-10-26", 9000),
    ],
  });
  const snaps = planBudgets(ctx(d, MANUAL, "2026-10-26"));
  const home = summarizeHome(d, snaps, MANUAL, "2026-10-26");
  assert.equal(home.month.spent, 19000);
  assert.equal(home.week.spent, 9000);
});

test("区切りをまたぐ週：週の予算は、それぞれの日の額を足すだけ（区切りの終わりで切れ目が出ない）", () => {
  // 区切り 10/23〜11/24（33日）と次の区切り 11/25〜12/24（30日）。週 11/23(月)〜11/29(日)
  const week = { start: "2026-11-23", end: "2026-11-29" };
  const head = monthTotalSum(100000, PERIOD_DAYS, 31, 32); // 11/23・11/24
  const tail = monthTotalSum(100000, 30, 0, 4); // 11/25〜11/29
  assert.equal(weekBudgetAmount(MANUAL, [], week), head + tail);
  const d = data({ transactions: [daily("v1", "2026-10-30", 40000)] });
  const written = planBudgets(ctx(d, MANUAL, "2026-11-24"));
  assert.equal(written.find((b) => b.period === "week")?.amount, head + tail);
  // 給料日をこえたあとでも、足し直しはしない
  const snaps = written;
  assert.deepEqual(planBudgets(ctx(d, MANUAL, "2026-11-25", snaps)).filter((b) => b.period === "week"), []);
});

test("暦月の区切り：月の予算は暦月の日の額の合計", () => {
  const cal: BudgetSettings = { ...MANUAL, budgetMonthBoundary: "calendar" };
  assert.deepEqual(currentMonthSpan(cal, "2026-10-26"), { start: "2026-10-01", end: "2026-10-31" });
  assert.equal(weekBudgetAmount(cal, [], { start: "2026-10-01", end: "2026-10-31" }), 100000);
  // 暦月をまたぐ週 10/26〜11/1：10月の6日分＋11月の1日分
  assert.equal(weekBudgetAmount(cal, [], { start: "2026-10-26", end: "2026-11-01" }), monthTotalSum(100000, 31, 25, 30) + monthTotalSum(100000, 30, 0, 0));
});

test("決める：月の予算と今週の予算を日の額の合計で作る（mode は daily）。すでにあれば二重に作らない", () => {
  const d = data({ transactions: [daily("v1", "2026-10-24", 31100)] });
  const written = planBudgets(ctx(d, MANUAL, "2026-10-26"));
  const month = written.find((b) => b.period === "month");
  const week = written.find((b) => b.period === "week");
  assert.ok(month && week);
  assert.equal(month.amount, 100000);
  assert.equal(month.basis.mode, "daily");
  assert.deepEqual([month.start, month.end], ["2026-10-23", "2026-11-24"]);
  assert.equal(week.amount, monthTotalSum(100000, PERIOD_DAYS, 3, 9));
  assert.deepEqual([week.start, week.end], ["2026-10-26", "2026-11-01"]);
  assert.deepEqual(planBudgets(ctx(d, MANUAL, "2026-10-27", written)), []);
});

test("給料を待たずに決める（自分で決めた金額なので）", () => {
  const d = data({ transactions: [daily("v1", "2026-10-20", 1000)] });
  assert.equal(salaryEntered(d, { start: "2026-10-23", end: "2026-11-24" }), false);
  assert.equal(planBudgets(ctx(d, MANUAL, "2026-10-23")).find((b) => b.period === "month")?.amount, 100000);
});

test("旧設定（manual＋monthlyBudget、plans なし）：区切りの合計として動く。旧方式（mode manual）の過去の記録は触らない", () => {
  const d = data({ transactions: [daily("v1", "2026-10-24", 31100)] });
  const oldWeek = snap("w_old", "week", "2026-10-19", "2026-10-25", 12345, { mode: "manual", monthBudget: 100000 });
  const written = planBudgets(ctx(d, MANUAL, "2026-10-26", [oldWeek]));
  assert.equal(written.find((b) => b.period === "month")?.amount, 100000);
  assert.equal(written.some((b) => b.id === "w_old"), false, "旧方式の過去の記録は書き換えない");
});

test("金額（決め方）を変えても、変えた日より前の記録は変わらない。次の区切りから効く", () => {
  const d = data({ transactions: [daily("v1", "2026-10-24", 31100)] });
  const made = planBudgets(ctx(d, MANUAL, "2026-10-26"));
  const changed: BudgetSettings = {
    ...MANUAL,
    budgetPlans: [
      { from: "2026-10-23", rule: { kind: "monthTotal", amount: 100000 } },
      { from: "2026-11-25", rule: { kind: "monthTotal", amount: 150000 } },
    ],
  };
  assert.deepEqual(planBudgets(ctx(d, changed, "2026-10-27", made)), [], "今の区切りは変わらない");
  const next = planBudgets(ctx(d, changed, "2026-11-25", made));
  assert.equal(next.find((b) => b.period === "month")?.amount, 150000);
  // 今日から変えると、今日より前の日の額はそのまま
  const fromToday: BudgetSettings = { ...MANUAL, budgetPlans: [{ from: "2026-10-23", rule: { kind: "monthTotal", amount: 100000 } }, { from: "2026-10-27", rule: { kind: "perDay", amount: 5000 } }] };
  const redo = planBudgets(ctx(d, fromToday, "2026-10-27", made));
  const month = redo.find((b) => b.period === "month");
  assert.equal(month?.id, made.find((b) => b.period === "month")?.id);
  assert.equal(month?.amount, monthTotalSum(100000, PERIOD_DAYS, 0, 3) + 5000 * 29);
});

test("日の種類の付け替え：開いたとき、直近8週間の日ごとの記録を計算し直す。9週間前や旧方式は触らない", () => {
  const rule = { kind: "dayTypes" as const, types: [{ id: "work", name: "仕事日", amount: 1000 }, { id: "off", name: "休日", amount: 3000 }], pattern: { kind: "weekday" as const, byWeekday: ["work", "work", "work", "work", "work", "off", "off"] } };
  const s: BudgetSettings = { ...AUTO, budgetMode: "manual", monthlyBudget: null, budgetPlans: [{ from: "2026-01-01", rule }] };
  const d = data({ transactions: [daily("v1", "2026-10-24", 100)] });
  // 2週前の週（9/28〜10/4）：記録は 1000×5＋3000×2 = 11000
  const recent = snap("w_recent", "week", "2026-09-28", "2026-10-04", 11000, { mode: "daily" });
  const old = snap("w_old9", "week", "2026-08-24", "2026-08-30", 1, { mode: "daily" });
  const oldManual = snap("w_manual", "week", "2026-09-21", "2026-09-27", 1, { mode: "manual" });
  assert.deepEqual(planBudgets(ctx(d, s, "2026-10-26", [recent, old, oldManual])).filter((b) => b.id.startsWith("w_")), []);
  // 10/1（木）を休日に付け替えると、その週の記録が計算し直される
  const withOverride: BudgetSettings = { ...s, dayTypeOverrides: { "2026-10-01": "off" } };
  const written = planBudgets(ctx(d, withOverride, "2026-10-26", [recent, old, oldManual]));
  assert.equal(written.find((b) => b.id === "w_recent")?.amount, 13000);
  assert.equal(written.some((b) => b.id === "w_old9" || b.id === "w_manual"), false);
});

test("予算の決め方を切り替えると、今の区切りの記録が入れ替わる（自動→自分で決める→自動）", () => {
  const d = data({ categories: [salParent], transactions: [daily("v1", "2026-10-24", 31100), tx("sal", { type: "income", date: "2026-10-23", amount: 300000, categoryId: "seed:income:給与" })] });
  const auto = planBudgets(ctx(d, AUTO, "2026-10-26"));
  const autoMonth = auto.find((b) => b.period === "month")!;
  assert.notEqual(autoMonth.basis.mode, "daily");
  const toManual = planBudgets(ctx(d, MANUAL, "2026-10-26", auto));
  const m = toManual.find((b) => b.period === "month")!;
  assert.equal(m.id, autoMonth.id);
  assert.equal(m.amount, 100000);
  assert.equal(m.basis.mode, "daily");
  const back = planBudgets(ctx(d, AUTO, "2026-10-26", toManual));
  assert.equal(back.find((b) => b.period === "month")?.basis.mode, undefined);
  assert.equal(back.find((b) => b.period === "week")?.basis.mode, undefined);
});

test("自動の予算の計算は変わらない（週の予算＝使える額÷残り日数×日数）", () => {
  const d = data({ categories: [salParent], transactions: [tx("sal", { type: "income", date: "2026-10-23", amount: 300000, categoryId: "seed:income:給与" })] });
  const written = planBudgets(ctx(d, AUTO, "2026-10-26"));
  const u = calcUsable(d, AUTO, "2026-10-26", { asOf: true });
  assert.equal(written.find((b) => b.period === "week")?.amount, u.perDay * 7);
  assert.equal(weekBudgetAmount(AUTO, written, { start: "2026-10-26", end: "2026-11-01" }), u.perDay * 7);
  assert.equal(weekBudgetAmount(AUTO, [], { start: "2026-10-26", end: "2026-11-01" }), null);
});

test("ホーム：自分で決めた予算で出し、使い切れる上限（自動の計算）を併記する。日の額の線を出す", () => {
  const d = data({ categories: [salParent], transactions: [daily("v1", "2026-10-24", 31100), tx("sal", { type: "income", date: "2026-10-23", amount: 300000, categoryId: "seed:income:給与" })] });
  const snaps = planBudgets(ctx(d, MANUAL, "2026-10-26"));
  const home = summarizeHome(d, snaps, MANUAL, "2026-10-26");
  const weekBudget = monthTotalSum(100000, PERIOD_DAYS, 3, 9);
  assert.equal(home.manual, true);
  assert.equal(home.month.snapshot?.amount, 100000);
  assert.equal(home.week.remaining, weekBudget);
  assert.equal(home.week.dayAmounts?.length, 7);
  assert.equal(home.week.dayAmounts?.reduce((a, b) => a + b, 0), weekBudget);
  assert.equal(home.week.dayTypeIds, null);
  assert.ok(home.limit);
  const u = calcUsable(d, MANUAL, "2026-10-26");
  assert.equal(home.limit.week, Math.floor((u.usable * 7) / u.days));
  assert.equal(typeof home.limit.month, "number");
  // 自動のときは併記しない・日の額の線もない
  const autoHome = summarizeHome(d, [], AUTO, "2026-10-26");
  assert.equal(autoHome.limit, null);
  assert.equal(autoHome.week.dayAmounts, null);
  assert.equal(backupNotice({ lastBackupAt: null, backupReminderDays: 14 }, false, "2026-10-26"), null);
});

test("ホーム：使える額が日の額より少ないときは、使える額で抑える", () => {
  const d = data({ accounts: [account("a1", { group: "bank", openingBalance: 5000 })] });
  const s: BudgetSettings = { ...AUTO, budgetMode: "manual", monthlyBudget: null, budgetPlans: [{ from: "2026-10-23", rule: { kind: "perDay", amount: 10000 } }] };
  const snaps = planBudgets(ctx(data({ accounts: d.accounts, transactions: [daily("v1", "2026-10-24", 100)] }), s, "2026-10-26"));
  const home = summarizeHome(data({ accounts: d.accounts, transactions: [daily("v1", "2026-10-24", 100)] }), snaps, s, "2026-10-26");
  assert.equal(home.week.snapshot?.amount, 70000);
  assert.equal(home.week.capped, true);
  assert.ok((home.week.budget ?? 0) < 70000);
});

test("逆転のチェック：今日から区切りの終わりまでの日の額の合計が使える額をこえたら知らせる", () => {
  const d = data({ accounts: [account("a1", { group: "bank", openingBalance: 100000 })], transactions: [daily("v1", "2026-10-20", 1)] });
  const plans = [{ from: "2026-10-26", rule: { kind: "perDay" as const, amount: 5000 } }];
  const u = Math.max(0, calcUsable(d, AUTO, "2026-10-26").usable);
  const over = budgetOverspend(d, AUTO, plans, "2026-10-26");
  assert.ok(over);
  assert.equal(over.total, 5000 * 30); // 10/26〜11/24
  assert.equal(over.usable, u);
  assert.equal(over.fitPerDay, Math.floor(u / 30));
  assert.equal(budgetOverspend(d, AUTO, [{ from: "2026-10-26", rule: { kind: "perDay", amount: 100 } }], "2026-10-26"), null);
});

test("週の予算額の関数：自分で決めるときは日の合計、自動はその週の記録の金額（なければ null）", () => {
  const span = { start: "2026-10-26", end: "2026-11-01" };
  const perDay: BudgetSettings = { ...AUTO, budgetMode: "manual", monthlyBudget: null, budgetPlans: [{ from: "2026-10-23", rule: { kind: "perDay", amount: 2000 } }] };
  assert.equal(weekBudgetAmount(perDay, [], span), 14000);
  assert.equal(weekBudgetAmount(AUTO, [snap("w", "week", span.start, span.end, 9999)], span), 9999);
  assert.equal(weekBudgetAmount(AUTO, [], span), null);
});

test("使い切れる上限（月）は今日の時点の使える額＋この区切りで使った額。途中の残高修正を入れる（v0.18.1）", () => {
  const base = { categories: [salParent], transactions: [daily("v1", "2026-10-24", 31100), tx("sal", { type: "income", date: "2026-10-23", amount: 300000, categoryId: "seed:income:給与" })] };
  const d = data(base);
  const snaps = planBudgets(ctx(d, MANUAL, "2026-10-26"));
  const home = summarizeHome(d, snaps, MANUAL, "2026-10-26");
  const u = calcUsable(d, MANUAL, "2026-10-26");
  assert.equal(home.limit?.month, Math.max(0, u.usable) + home.month.spent);
  // 区切りの途中で実際の残高に合わせて減らすと、月の上限も下がる（以前は区切りの始まりの残高のままだった）
  const first = d.transactions.find((t) => t.id === "sal")!;
  const lowered = data({ ...base, transactions: [...base.transactions, tx("adj", { type: "adjustment", date: "2026-10-25", amount: -100000, accountId: first.accountId })] });
  const after = summarizeHome(lowered, snaps, MANUAL, "2026-10-26");
  assert.equal(after.limit?.month, (home.limit?.month ?? 0) - 100000);
});

// ---- 自動の月の予算を給料込みで決める ----

const salaryCat = category("c_sal", { kind: "income", parentId: "seed:income:給与" });
const dedCat = category("c_ded");

function salaryData(extra: Partial<BudgetData> = {}): BudgetData {
  return data({
    accounts: [account("a1", { group: "bank", openingBalance: 300000 })],
    categories: [salaryCat, dedCat],
    // 区切りの始まり 10/23 より後（10/25）の日付で入った給料と、同じ日・同じ口座の控除
    transactions: [
      tx("sal", { type: "income", date: "2026-10-25", amount: 400000, categoryId: "c_sal", content: "テスト給与" }),
      tx("ded", { type: "expense", date: "2026-10-25", amount: 100000, categoryId: "c_ded", content: "テスト控除" }),
      tx("other", { type: "expense", date: "2026-10-28", amount: 7000, categoryId: "c_ded" }), // 別の日は給料の1枚に入らない
    ],
    ...extra,
  });
}

test("給料の明細1枚分：給与の収入と、同じ日・同じ口座の控除。別の日は入らない", () => {
  const ids = salaryBatchIn(salaryData(), { start: "2026-10-23", end: "2026-11-24" }).map((t) => t.id).sort();
  assert.deepEqual(ids, ["ded", "sal"]);
  assert.deepEqual(salaryBatchIn(data(), { start: "2026-10-23", end: "2026-11-24" }), []);
});

test("給料明細から入れたもの（payrollBatchId）は、同じ明細の全部が1枚分。給料の判定にも使う", () => {
  const d = salaryData({
    categories: [dedCat], // 給与の分類ではないが、給料明細から入れた
    transactions: [
      tx("sal", { type: "income", date: "2026-10-25", amount: 400000, categoryId: "c_ded", payrollBatchId: "b1" }),
      tx("ded", { type: "expense", date: "2026-10-25", amount: 100000, categoryId: "c_ded", payrollBatchId: "b1" }),
      tx("ded2", { type: "expense", date: "2026-10-25", amount: 5000, categoryId: "c_ded", payrollBatchId: "b2" }),
    ],
  });
  assert.equal(salaryEntered(d, { start: "2026-10-23", end: "2026-11-24" }), true);
  assert.deepEqual(salaryBatchIn(d, { start: "2026-10-23", end: "2026-11-24" }).map((t) => t.id).sort(), ["ded", "sal"]);
});

test("自動の月の予算：区切りの始まりの前日までの残高に、区切りの中の給料1枚分を足して決める", () => {
  // 300,000 + 400,000 − 100,000 = 600,000（防衛資金なし）。10/28 の別の支出は決まった出費ではない（繰り返しではない）
  const plan = monthBudgetPlanPayday(salaryData(), AUTO, "2026-10-23");
  assert.equal(plan.amount, 600000);
  const month = planBudgets(ctx(salaryData(), AUTO, "2026-10-26")).find((b) => b.period === "month");
  assert.equal(month?.amount, 600000);
});

test("給料がまだなら月の予算を決めない。入ったあとで決め直すと給料込みの額になる", () => {
  const before = salaryData({ transactions: [tx("other", { type: "expense", date: "2026-10-20", amount: 7000, categoryId: "c_ded" })] });
  assert.equal(planBudgets(ctx(before, AUTO, "2026-10-26")).find((b) => b.period === "month"), undefined);
  // 給料なしの残高で決めた記録（昔の動き）→ 給料が入ってから決め直すと給料込み
  const old = snap("m_old", "month", "2026-10-23", "2026-11-24", 92795);
  const redo = planRecalcMonth(ctx(salaryData(), AUTO, "2026-10-26", [old])).find((b) => b.period === "month");
  assert.equal(redo?.id, "m_old");
  assert.equal(redo?.amount, 600000);
});

// ---- 先の日付の明細（今日までの残高） ----

test("使える額：残高は今日までの明細。先の日付の支出は、次の給料日の前日まで決まった出費に入る", () => {
  const d = data({
    accounts: [account("a1", { group: "bank", openingBalance: 200000 }), account("a2", { group: "bank", openingBalance: 50000 }), account("a3", { group: "investment", includeInUsable: false, openingBalance: 0 })],
    transactions: [
      tx("past", { date: "2026-10-20", amount: 10000 }),
      tx("fut", { date: "2026-10-27", amount: 30000 }), // 先の日付の支出
      tx("fut_far", { date: "2026-12-01", amount: 99999 }), // 次の給料日の後 → 入れない
      tx("fut_inc", { type: "income", date: "2026-10-28", amount: 500000 }), // 先の収入は入れない
      tx("fut_tr", { type: "transfer", date: "2026-10-27", amount: 20000, toAccountId: "a2" }), // 使える資産どうし → 入れない
      tx("fut_inv", { type: "transfer", date: "2026-10-29", amount: 15000, toAccountId: "a3" }), // 使えない資産へ → 入る
    ],
  });
  const r = calcUsable(d, AUTO, "2026-10-26");
  assert.equal(r.usableAssets, 200000 - 10000 + 50000, "今日までの残高");
  assert.equal(r.committedFuture, 30000 + 15000);
  assert.equal(r.committed, 45000);
  assert.equal(r.usable, 240000 - 45000);
  assert.deepEqual(r.items.filter((i) => i.kind === "future").map((i) => `${i.date}:${i.amount}`), ["2026-10-27:30000", "2026-10-29:15000"]);
});
