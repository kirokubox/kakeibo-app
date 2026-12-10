import assert from "node:assert/strict";
import test from "node:test";
import type { BudgetSettings } from "../src/budgetLogic.js";
import { OUTLOOK_LENGTHS, buildOutlook, completedWeeks, fixedEstimate, futurePeriods, median, pastPeriods, payrollIncomeBetween, periodLabel, scaleWeekly, summarizeOutlook, variableEstimate } from "../src/outlookLogic.js";
import { outlookRow } from "../src/outlookRows.js";
import type { OutlookData } from "../src/outlookLogic.js";
import type { Payroll, PlannedExpense, Recurring, ReserveMove } from "../src/types.js";
import { T0, account, category, emptyData, tx } from "./fixtures.js";

const S: BudgetSettings = { payday: 25, paydayHolidayShift: "before", defenseFund: 100000, budgetMonthBoundary: "payday" };

const payroll: Payroll = {
  id: "p1", createdAt: T0, updatedAt: T0, deletedAt: null, name: "テスト給与", accountId: "a1", day: 25, holidayShift: "before",
  lines: [
    { lineId: "l1", kind: "pay", categoryId: "c1", label: "基本給", amount: 300000 },
    { lineId: "l2", kind: "deduction", categoryId: "c1", label: "控除", amount: 60000 },
  ],
};
const rent: Recurring = {
  id: "r1", createdAt: T0, updatedAt: T0, deletedAt: null,
  template: { type: "expense", amount: 80000, accountId: "a1", categoryId: "fix", content: "テスト家賃", memo: "" },
  rule: { every: "month", day: 27 }, startDate: "2026-09-27", generatedThrough: "2026-09-27", holidayShift: "none", estimated: false,
};
const plan = (id: string, month: string, amount: number, extra: Partial<PlannedExpense> = {}): PlannedExpense => ({
  id, createdAt: T0, updatedAt: T0, deletedAt: null, name: `テスト予定${id}`, month, amount, ...extra,
});

// 終わった8週（月曜始まり。2026-10-26 は月曜）：8/31・9/7・…・10/19 の週
const WEEKS = ["2026-08-31", "2026-09-07", "2026-09-14", "2026-09-21", "2026-09-28", "2026-10-05", "2026-10-12", "2026-10-19"];
const day = (week: string, plus: number) => {
  const d = new Date(`${week}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + plus);
  return d.toISOString().slice(0, 10);
};

/** 架空データ：変動費は毎週 7,000（うち5週は取り置きから 2,000 も）、繰り返しにしていない固定費は毎週 1,400 */
function sample(): OutlookData {
  const d = emptyData();
  const txs = [tx("first", { date: "2026-07-01", amount: 1000, categoryId: "var" })];
  const moves: ReserveMove[] = [{ id: "m0", createdAt: T0, updatedAt: T0, deletedAt: null, reserveId: "rs1", kind: "assign", amount: 50000, date: "2026-08-01" }];
  WEEKS.forEach((w, n) => {
    txs.push(tx(`v${n}`, { date: day(w, 2), amount: 7000, categoryId: "var" }));
    txs.push(tx(`f${n}`, { date: day(w, 3), amount: 1400, categoryId: "fix" }));
    if (n < 5) {
      txs.push(tx(`r${n}`, { date: day(w, 4), amount: 2000, categoryId: "var", reserveId: "rs1" }));
      moves.push({ id: `ms${n}`, createdAt: T0, updatedAt: T0, deletedAt: null, reserveId: "rs1", kind: "spend", amount: 2000, date: day(w, 4), txId: `r${n}` });
    }
  });
  // 見込みに入れないもの：繰り返しから作られた支出・予定出費に結んだ支出・給料明細の控除・立替（自分の分0円）
  txs.push(tx("gen", { date: day(WEEKS[7], 1), amount: 50000, categoryId: "var", recurringId: "r-old" }));
  txs.push(tx("gen-f", { date: day(WEEKS[7], 1), amount: 60000, categoryId: "fix", recurringId: "r-old2" }));
  txs.push(tx("lnk", { date: day(WEEKS[6], 1), amount: 90000, categoryId: "var" }));
  txs.push(tx("ded", { date: day(WEEKS[5], 1), amount: 30000, categoryId: "var", payrollId: "p1" }));
  txs.push(tx("reimb", { date: day(WEEKS[4], 1), amount: 10000, categoryId: "var", reimbursement: { counterparty: "テスト友人", amount: 10000 } }));
  // 先の日付の明細：変動費 11/3、固定費 12/1
  txs.push(tx("fut-v", { date: "2026-11-03", amount: 4000, categoryId: "var" }));
  txs.push(tx("fut-f", { date: "2026-12-01", amount: 5000, categoryId: "fix" }));
  const lunch: Recurring = {
    id: "r2", createdAt: T0, updatedAt: T0, deletedAt: null,
    template: { type: "expense", amount: 3000, accountId: "a1", categoryId: "var", content: "テスト弁当", memo: "" },
    rule: { every: "month", day: 1 }, startDate: "2026-11-01", holidayShift: "none", estimated: false,
  };
  return {
    ...d,
    accounts: [account("a1", { group: "bank", openingBalance: 800000 }), account("a3", { group: "investment", includeInUsable: false, openingBalance: 200000 })],
    categories: [category("fix", { costType: "fixed" }), category("var", { costType: "variable" })],
    transactions: txs,
    recurrings: [rent, lunch],
    payrolls: [payroll],
    reserves: [{ id: "rs1", createdAt: T0, updatedAt: T0, deletedAt: null, name: "テスト取り置き" }],
    reserveMoves: moves,
    plannedExpenses: [
      plan("old", "2026-09", 3000), // 過ぎてしまった月 → 今の区切り
      plan("dec", "2026-12", 20000, { reserveId: "rs1" }), // 取り置きと結んでいても全額
      plan("paid", "2026-10", 90000, { doneAt: T0, doneTxId: "lnk" }),
    ],
  };
}

test("区切りの列：今の区切りから3か月・6か月、見出し", () => {
  const three = futurePeriods("2026-10-26", S, 3);
  assert.deepEqual(three, [
    { start: "2026-10-23", end: "2026-11-24" },
    { start: "2026-11-25", end: "2026-12-24" },
    { start: "2026-12-25", end: "2027-01-24" }, // 2027-01-25 は月曜で給料日
  ]);
  assert.equal(futurePeriods("2026-10-26", S, 6).length, 6);
  assert.equal(periodLabel("2026-10-23", "2026-11-24"), "10/23〜11/24");
  assert.deepEqual(pastPeriods("2026-10-26", S, 3), [
    { start: "2026-09-25", end: "2026-10-22" },
    { start: "2026-08-25", end: "2026-09-24" },
    { start: "2026-07-24", end: "2026-08-24" },
  ]);
});

test("給料明細の手取りの見込み：その日の給料明細をすでに入れていれば数えない", () => {
  const d = sample();
  const items = payrollIncomeBetween(d, "2026-11-01", "2026-12-31");
  assert.deepEqual(items.map((i) => `${i.date}:${i.amount}`), ["2026-11-25:240000", "2026-12-25:240000"]);
  const entered = { ...d, transactions: [...d.transactions, tx("pay", { type: "income", date: "2026-11-25", amount: 240000, payrollId: "p1" })] };
  assert.deepEqual(payrollIncomeBetween(entered, "2026-11-01", "2026-12-31").map((i) => i.date), ["2026-12-25"]);
  // 前回の金額が手取りの見込みになる
  const updated = { ...d, payrolls: [{ ...payroll, lastAmounts: { l1: 310000 } }] };
  assert.equal(payrollIncomeBetween(updated, "2026-11-01", "2026-11-30")[0].amount, 250000);
});

test("見通しの長さ：3か月・6か月・1年(12列)", () => {
  assert.deepEqual(OUTLOOK_LENGTHS, [3, 6, 12]);
  assert.equal(futurePeriods("2026-10-26", S, 12).length, 12);
  const o = buildOutlook(sample(), S, "2026-10-26", 12);
  assert.equal(o.columns.length, 12);
  // 区切りは給料日ごとに途切れず続き、期末の見込みは次の列の期のはじめになる
  for (let i = 1; i < 12; i++) {
    assert.equal(o.columns[i].openAssets, o.columns[i - 1].closing);
    const prevEnd = o.columns[i - 1].end;
    const next = new Date(`${prevEnd}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    assert.equal(o.columns[i].start, next.toISOString().slice(0, 10));
  }
  assert.equal(o.columns[11].start, "2027-09-24"); // 2027-09-25 は土曜 → 前の平日
  // 3か月・6か月の最初の3・6列は、1年の最初の列と同じ
  assert.deepEqual(buildOutlook(sample(), S, "2026-10-26", 3).columns, o.columns.slice(0, 3));
  assert.deepEqual(buildOutlook(sample(), S, "2026-10-26", 6).columns, o.columns.slice(0, 6));
});

test("まとめ：収入−出費の合計・期末の見込みが一番低い区切り・生活防衛資金を下回る区切りの数", () => {
  const o = buildOutlook(sample(), { ...S, defenseFund: 500000 }, "2026-10-26", 12);
  const sm = summarizeOutlook(o.columns);
  assert.equal(sm.net, o.columns.reduce((a, c) => a + c.net, 0));
  const lowest = o.columns.reduce((m, c) => (c.closing < m.closing ? c : m));
  assert.deepEqual(sm.lowest, { start: lowest.start, end: lowest.end, closing: lowest.closing });
  assert.equal(sm.belowCount, o.columns.filter((c) => c.belowFund).length);
  assert.ok(sm.belowCount >= 2);
  // 手計算できる小さな例：期末 100, 50, 50, 200 → 一番低いのは早い方の 50
  const col = (start: string, closing: number, net: number, belowFund: boolean) => ({ start, end: start, closing, net, belowFund }) as never;
  const small = summarizeOutlook([col("2026-10-23", 100, 10, false), col("2026-11-25", 50, -50, true), col("2026-12-25", 50, 0, true), col("2027-01-25", 200, 150, false)]);
  assert.deepEqual(small, { net: 110, lowest: { start: "2026-11-25", end: "2026-11-25", closing: 50 }, belowCount: 2 });
  assert.deepEqual(summarizeOutlook([]), { net: 0, lowest: null, belowCount: 0 });
});


test("中央値・終わった週（v4.2.0）", () => {
  assert.equal(median([]), 0);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([0, 7000, 7000, 21000]), 7000);
  assert.equal(scaleWeekly(7000, 30), 30000);
  const weeks = completedWeeks(sample().transactions, "2026-10-26", "monday");
  assert.equal(weeks.length, 8);
  assert.deepEqual(weeks[0], { start: "2026-10-19", end: "2026-10-25" });
  // 明細が始まった週は途中からなので数えない。今週だけなら0週
  assert.equal(completedWeeks([tx("a", { date: "2026-10-14" })], "2026-10-26", "monday").length, 1);
  assert.equal(completedWeeks([tx("a", { date: "2026-10-20" })], "2026-10-26", "monday").length, 0);
});

test("変動費・固定費の見込み：取り置きから払った分は入れ、繰り返し・予定出費に結んだ支出・控除・立替は入れない（v4.2.0）", () => {
  const d = sample();
  const v = variableEstimate(d, "2026-10-26", "monday");
  assert.equal(v.weeks, 8);
  assert.equal(v.daily, 7000);
  assert.equal(v.fromReserve, 2000); // 8週のうち5週が 2,000
  assert.equal(v.perWeek, 9000);
  const f = fixedEstimate(d, "2026-10-26", "monday");
  assert.deepEqual(f, { weeks: 8, perWeek: 1400 });
});

test("見通しの表：期首・収入・固定費・変動費・特別費・期末を手計算と合わせる（v4.2.0）", () => {
  const d = sample();
  const o = buildOutlook(d, S, "2026-10-26", 3);
  const [c0, c1, c2] = o.columns;
  // 期首：今日の使える資産（取り置きの分も含む。投資は含めない）
  const spentSoFar = d.transactions.filter((t) => t.type === "expense" && t.date <= "2026-10-26").reduce((a, t) => a + t.amount, 0);
  assert.equal(c0.openAssets, 800000 - spentSoFar);
  assert.equal(o.reserveTotal, 50000 - 10000);
  assert.equal(o.defenseFund, 100000);
  // 今の区切り 10/26〜11/24 は30日
  assert.equal(c0.days, 30);
  assert.equal(c0.income, 10000); // まだ返ってこない立替
  assert.equal(c0.fixedEstimate, 6000); // 1,400 ÷7 × 30
  assert.equal(c0.fixed, 80000 + 6000); // 家賃 10/27
  assert.equal(c0.variableEstimate, 38571); // 9,000 ÷7 × 30
  assert.equal(c0.variable, 38571 + 3000 + 4000); // 弁当の繰り返し 11/1・先の日付 11/3
  assert.equal(c0.special, 3000);
  assert.equal(c0.net, 10000 - 86000 - 45571 - 3000);
  assert.equal(c0.closing, c0.openAssets + c0.net);
  // 次の区切り 11/25〜12/24
  assert.equal(c1.openAssets, c0.closing);
  assert.equal(c1.income, 240000); // 手取り 300,000 − 60,000
  assert.equal(c1.fixed, 80000 + 5000 + 6000);
  assert.equal(c1.variable, 38571 + 3000);
  assert.equal(c1.special, 20000); // 取り置きと結んでいても全額
  assert.deepEqual(c1.variableItems.map((i) => `${i.kind}:${i.date}:${i.amount}`), ["recurring:2026-12-01:3000"]);
  assert.deepEqual(c1.fixedItems.map((i) => `${i.kind}:${i.date}:${i.amount}`).sort(), ["future:2026-12-01:5000", "recurring:2026-11-27:80000"]);
  assert.equal(c2.openAssets, c1.closing);
  // 出費の列＝固定費＋変動費＋特別費
  const row = outlookRow(c1);
  assert.equal(row.expense, c1.fixed + c1.variable + c1.special);
  assert.equal(row.income, c1.income);
});

test("見通しの表：生活防衛資金を下回る区切りに印。0週なら変動費の見込みは出さない（v4.2.0）", () => {
  const o = buildOutlook(sample(), { ...S, defenseFund: 10_000_000 }, "2026-10-26", 3);
  assert.deepEqual(o.columns.map((c) => c.belowFund), [true, true, true]);
  const fresh = { ...sample(), transactions: [tx("now", { date: "2026-10-26", amount: 1000, categoryId: "var" })] };
  const f = buildOutlook(fresh, S, "2026-10-26", 3);
  assert.equal(f.columns[0].variableEstimate, null);
  assert.equal(f.columns[0].fixedEstimate, 0);
  assert.equal(f.columns[0].variable, 3000); // 弁当の繰り返しだけ
});

test("見通しの区切り：月の始まりが1日なら暦の月（v4.1.0・v4.2.0）", () => {
  assert.deepEqual(futurePeriods("2026-10-26", { ...S, budgetMonthBoundary: "calendar" }, 2), [
    { start: "2026-10-01", end: "2026-10-31" },
    { start: "2026-11-01", end: "2026-11-30" },
  ]);
  const o = buildOutlook(sample(), { ...S, budgetMonthBoundary: "calendar" }, "2026-10-26", 3);
  assert.equal(o.columns[0].days, 6); // 10/26〜10/31
});
