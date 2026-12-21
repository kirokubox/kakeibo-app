import assert from "node:assert/strict";
import test from "node:test";
import {
  adjustmentStats,
  assetTrend,
  assetTrendAt,
  categoryBreakdown,
  categoryDifference,
  comparableBreakdown,
  comparisonRangeLabel,
  hasKindRecords,
  categoryColors,
  categoryTransactions,
  categoryTrend,
  incomeExpenseTrend,
  lastMonths,
  monthBudgetBars,
  periodAround,
  previousComparisonRange,
  paydayUsableTrend,
  pieSlices,
  shiftSummaryPeriod,
  savingsRate,
  followTrendWindow,
  summaryEntryDate,
  summaryRange,
  summaryTrendRanges,
  switchDay,
  focusDetail,
  moneyKindBreakdown,
  moneyKindTrend,
  tagSpendBreakdown,
  weekBudgetBars,
} from "../src/summaryLogic.js";
import { SATISFIED_TAG_ID, buildInitialTags } from "../src/tagLogic.js";
import type { BudgetSnapshot, Category, Transaction } from "../src/types.js";
import { T0, account, category, emptyData, tx } from "./fixtures.js";

const cats: Category[] = [
  category("p1", { name: "食費", order: 0 }),
  category("c1", { parentId: "p1", name: "ごはん" }),
  category("c2", { parentId: "p1", name: "外食", order: 1 }),
  category("p2", { name: "趣味", order: 1 }),
  category("c3", { parentId: "p2", name: "本" }),
  category("i1", { kind: "income", name: "給与" }),
  category("i2", { kind: "income", parentId: "i1", name: "給与" }),
];
const OCT = { start: "2026-10-01", end: "2026-10-31" };

/** 固定費の分類の id（テスト用） */
const FIXED: ReadonlySet<string> = new Set(["cFix"]);

test("分類の前月・前年同月差は金額差、貯蓄率は収入ゼロなら空欄", () => {
  assert.equal(categoryDifference(2500, 3000), -500);
  assert.equal(categoryDifference(2500, 0), 2500);
  assert.equal(savingsRate(10000, 7000), 0.3);
  assert.equal(savingsRate(0, 7000), null);
});

test("分類別の前月・前年同月差を、それぞれの暦月の明細から計算する", () => {
  const rows = [
    tx("current", { type: "expense", date: "2026-10-10", amount: 2500, categoryId: "c1" }),
    tx("previous", { type: "expense", date: "2026-09-10", amount: 3000, categoryId: "c1" }),
    tx("last-year", { type: "expense", date: "2025-10-10", amount: 1000, categoryId: "c1" }),
  ];
  const amount = (date: string) => categoryBreakdown(rows, cats, "expense", summaryRange(periodAround("month", date))).rows[0]?.amount ?? 0;
  assert.equal(categoryDifference(amount("2026-10-01"), amount("2026-09-01")), -500);
  assert.equal(categoryDifference(amount("2026-10-01"), amount("2025-10-01")), 1500);
});

test("給料日区切りの使える額は休日調整を含み、今の区切りだけ今日時点", () => {
  const data = emptyData();
  data.accounts = [account("a1", { openingBalance: 1000 })];
  data.transactions = [tx("before", { type: "expense", date: "2026-10-22", amount: 100 }), tx("today", { type: "income", date: "2026-10-23", amount: 500 })];
  const bars = paydayUsableTrend(data, { payday: 25, paydayHolidayShift: "before", defenseFund: 0, budgetMonthBoundary: "payday" }, "2026-10-26", 2);
  assert.deepEqual(bars.map(({ start, end, date, current }) => ({ start, end, date, current })), [
    { start: "2026-09-25", end: "2026-10-22", date: "2026-10-22", current: false },
    { start: "2026-10-23", end: "2026-11-24", date: "2026-10-26", current: true },
  ]);
  assert.deepEqual(bars.map((bar) => bar.usable), [900, 1400]);
});

test("期間：週は月曜〜日曜、月・年は暦月・暦年、任意は向きを直す", () => {
  assert.deepEqual(summaryRange(periodAround("week", "2026-10-28")), { start: "2026-10-26", end: "2026-11-01" });
  assert.deepEqual(summaryRange(periodAround("month", "2026-02-10")), { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(summaryRange(periodAround("year", "2026-10-26")), { start: "2026-01-01", end: "2026-12-31" });
  const custom = { kind: "custom" as const, anchor: "2026-10-26", customStart: "2026-10-20", customEnd: "2026-10-10" };
  assert.deepEqual(summaryRange(custom), { start: "2026-10-10", end: "2026-10-20" });
});

test("期間の種類を切り替えるときの基準：今日が期間に入っていれば今日、なければ期間の初め", () => {
  const month = periodAround("month", "2026-10-26");
  assert.equal(switchDay(month, "2026-10-26"), "2026-10-26");
  assert.deepEqual(summaryRange(periodAround("week", switchDay(month, "2026-10-26"))), { start: "2026-10-26", end: "2026-11-01" });
  const lastMonth = shiftSummaryPeriod(month, -1);
  assert.equal(switchDay(lastMonth, "2026-10-26"), "2026-09-01");
});

test("期間のずらし：週・月（年またぎ）・年・任意（同じ長さ）", () => {
  assert.equal(shiftSummaryPeriod(periodAround("week", "2026-10-26"), -1).anchor, "2026-10-19");
  assert.equal(shiftSummaryPeriod(periodAround("month", "2026-01-15"), -1).anchor, "2025-12-01");
  assert.equal(shiftSummaryPeriod(periodAround("year", "2026-10-26"), 1).anchor, "2027-01-01");
  const c = { kind: "custom" as const, anchor: "", customStart: "2026-10-01", customEnd: "2026-10-10" };
  const next = shiftSummaryPeriod(c, 1);
  assert.deepEqual([next.customStart, next.customEnd], ["2026-10-11", "2026-10-20"]);
});

test("分類別：大分類→小分類、大きい順、割合。立替は除き、期間外・振替・削除済みは数えない", () => {
  const list = [
    tx("a", { categoryId: "c1", amount: 3000 }),
    tx("b", { categoryId: "c2", amount: 1000, reimbursement: { counterparty: "テスト", amount: 400 } }), // 600
    tx("c", { categoryId: "c3", amount: 2000 }),
    tx("d", { categoryId: "c1", amount: 9999, date: "2026-09-30" }),
    tx("e", { type: "transfer", categoryId: undefined, amount: 5000 }),
    tx("f", { categoryId: "c1", amount: 100, deletedAt: T0 }),
    tx("g", { categoryId: "zzz", amount: 500 }), // 分類が見つからない
  ];
  const b = categoryBreakdown(list, cats, "expense", OCT);
  assert.equal(b.total, 6100);
  assert.deepEqual(
    b.rows.map((r) => [r.name, r.amount]),
    [["食費", 3600], ["趣味", 2000], ["分類なし", 500]],
  );
  assert.deepEqual(
    b.rows[0].children!.map((c) => [c.name, c.amount]),
    [["ごはん", 3000], ["外食", 600]],
  );
  assert.ok(Math.abs(b.rows[0].ratio - 3600 / 6100) < 1e-9);
});

test("分類別（収入）：返金は充てた額を除く", () => {
  const list = [tx("r", { type: "income", categoryId: "i2", amount: 2500, settles: { txId: "x" } }), tx("s", { type: "income", categoryId: "i2", amount: 1000 })];
  const b = categoryBreakdown(list, cats, "income", OCT, new Map([["r", 2000]]));
  assert.equal(b.total, 1500);
});

test("円グラフ：上位8つ＋その他にまとめる。色は大分類の並び順で一貫", () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({ id: `x${i}`, name: `分類${i}`, amount: 1000 - i * 10, ratio: 0, color: "#000" }));
  const slices = pieSlices(rows, 8);
  assert.equal(slices.length, 9);
  assert.equal(slices[8].name, "その他");
  assert.equal(slices[8].amount, rows.slice(8).reduce((s, r) => s + r.amount, 0));
  assert.equal(pieSlices(rows.slice(0, 5), 8).length, 5);
  const colors = categoryColors(cats, "expense");
  assert.notEqual(colors.get("p1"), colors.get("p2"));
  assert.equal(colors.get("p1"), categoryColors([...cats].reverse(), "expense").get("p1")); // 入力の順に左右されない
});

test("月ごとの推移：直近12か月（期間に関係なく）。大分類を選ぶと小分類を含む", () => {
  assert.deepEqual(lastMonths("2026-02", 3), ["2025-12", "2026-01", "2026-02"]);
  const list = [
    tx("a", { categoryId: "c1", amount: 100, date: "2026-10-05" }),
    tx("b", { categoryId: "c2", amount: 200, date: "2026-10-06" }),
    tx("c", { categoryId: "c1", amount: 50, date: "2026-08-06" }),
    tx("d", { categoryId: "c3", amount: 999, date: "2026-10-06" }),
    tx("e", { categoryId: "c1", amount: 7, date: "2025-09-30" }), // 12か月より前
  ];
  const parent = categoryTrend(list, cats, "p1", "expense", "2026-10");
  assert.equal(parent.length, 12);
  assert.equal(parent[11].amount, 300);
  assert.equal(parent[9].amount, 50);
  assert.equal(parent[0].month, "2025-11");
  assert.equal(parent.reduce((s, m) => s + m.amount, 0), 350);
  assert.equal(categoryTrend(list, cats, "c1", "expense", "2026-10")[11].amount, 100);
  assert.deepEqual(
    categoryTransactions(list, cats, "p1", "expense", OCT)
      .map((t) => t.id)
      .sort(),
    ["a", "b"],
  );
});

test("お金の種類とタグ（v3.0.0）：上は支出の合計＝100%、下は控除を除いた支出に対するタグ（古い tag は読み替え）", () => {
  const list = [
    tx("a", { tag: "daily", amount: 1000 }),
    tx("b", { tag: "satisfied", amount: 2000 }),
    tx("c", { tag: "regret", amount: 500 }),
    tx("d", { amount: 4000, categoryId: "cFix", reimbursement: { counterparty: "テスト", amount: 1000 } }), // 固定費の分類 3,000
    tx("g", { amount: 2000, payrollId: "pr1", tag: "daily" }), // 給料明細の控除
    tx("e", { type: "income", amount: 99999 }),
    tx("f", { tag: "daily", amount: 300, date: "2026-09-10" }),
  ];
  const k = moneyKindBreakdown(list, OCT, FIXED);
  assert.equal(k.total, 8500);
  assert.deepEqual(k.rows.map((r) => [r.key, r.amount]), [["variable", 3500], ["fixed", 3000], ["deduction", 2000]]);
  const tags = buildInitialTags(T0);
  const t = tagSpendBreakdown(list, OCT, FIXED, tags);
  assert.equal(t.base, 6500); // 控除は数えない
  assert.deepEqual(t.rows.map((r) => [r.name, r.amount, r.count]), [["タグなし", 4000, 2], ["満足", 2000, 1], ["見直し", 500, 1]]);
  assert.equal(t.overlap, false);
  const m = moneyKindTrend(list, "2026-10", FIXED);
  assert.equal(m.length, 12);
  assert.deepEqual(m[11].values, { variable: 3500, fixed: 3000, deduction: 2000 });
  assert.equal(m[10].values.variable, 300);
});

test("押した先の詳細：件数・親分類別・明細を金額の大きい順で返す（タグ・お金の種類）", () => {
  const list = [
    tx("a", { categoryId: "c1", tag: "satisfied", amount: 1000 }),
    tx("b", { categoryId: "c2", tagIds: [SATISFIED_TAG_ID], amount: 2500, reimbursement: { counterparty: "テスト", amount: 500 } }),
    tx("c", { categoryId: "c3", tag: "satisfied", amount: 1500 }),
    tx("d", { categoryId: "c1", tag: "regret", amount: 9999 }),
    tx("e", { categoryId: "c1", tag: "satisfied", amount: 5000, date: "2026-09-30" }),
  ];
  const tags = buildInitialTags(T0);
  const detail = focusDetail(list, cats, { kind: "tag", id: SATISFIED_TAG_ID }, OCT, FIXED, tags);
  assert.equal(detail.count, 3);
  assert.equal(detail.total, 4500);
  assert.deepEqual(detail.categories, [
    { id: "p1", name: "食費", count: 2, amount: 3000, stats: null },
    { id: "p2", name: "趣味", count: 1, amount: 1500, stats: null },
  ]);
  assert.deepEqual(detail.transactions.map((transaction) => transaction.id), ["b", "c", "a"]);
  assert.equal(focusDetail(list, cats, { kind: "money", key: "variable" }, OCT, FIXED, tags).count, 4);
});

test("月ごとの収入と支出：差額つき、返金は充てた額を除く", () => {
  const list = [
    tx("a", { type: "income", amount: 10000, date: "2026-10-25" }),
    tx("b", { amount: 4000, date: "2026-10-03" }),
    tx("c", { type: "income", amount: 700, date: "2026-09-02", settles: { txId: "x" } }),
    tx("d", { type: "transfer", amount: 123456, categoryId: undefined }),
  ];
  const r = incomeExpenseTrend(list, "2026-10", 12, new Map([["c", 500]]));
  assert.deepEqual(r[11], { month: "2026-10", income: 10000, expense: 4000, diff: 6000 });
  assert.equal(r[10].income, 200);
});

function snap(id: string, period: "week" | "month", start: string, end: string, amount: number): BudgetSnapshot {
  return { id, createdAt: T0, updatedAt: T0, deletedAt: null, period, start, end, amount, basis: {} };
}

test("予算と実績：直近12週。予算のない週は実績だけ。使った額は変動費（取り置き分を除く）", () => {
  const list = [
    tx("a", { tag: "daily", amount: 1000, date: "2026-10-26" }),
    tx("b", { tag: "regret", amount: 800, date: "2026-10-27" }),
    tx("c", { amount: 50000, date: "2026-10-27", categoryId: "cFix" }), // 固定費の分類は数えない
    tx("d", { tag: "satisfied", amount: 700, date: "2026-10-19" }),
  ];
  const bars = weekBudgetBars([snap("s1", "week", "2026-10-26", "2026-11-01", 20000)], list, "2026-10-28", new Map([["b", 300]]), FIXED);
  assert.equal(bars.length, 12);
  assert.deepEqual([bars[11].budget, bars[11].spent], [20000, 1500]);
  assert.deepEqual([bars[10].budget, bars[10].spent], [null, 700]);
  assert.equal(bars[11].start, "2026-10-26");
});

test("予算と実績：月は予算の記録の区切り。記録がなければ暦月で実績だけ", () => {
  const list = [tx("a", { tag: "daily", amount: 1000, date: "2026-10-26" }), tx("b", { tag: "daily", amount: 400, date: "2026-10-10" })];
  const snaps = [snap("m1", "month", "2026-09-25", "2026-10-24", 50000), snap("m2", "month", "2026-10-25", "2026-11-24", 60000)];
  const bars = monthBudgetBars(snaps, list, "2026-10-26", new Map(), FIXED);
  assert.deepEqual(
    bars.map((b) => [b.budget, b.spent]),
    [[50000, 400], [60000, 1000]],
  );
  const none = monthBudgetBars([], list, "2026-10-26", new Map(), FIXED);
  assert.equal(none.length, 12);
  assert.deepEqual([none[11].budget, none[11].spent], [null, 1400]);
});

test("資産の残高の推移：月末残高。使える資産の合計と資産ごと。月末より後の明細は入れない", () => {
  const accounts = [account("a1", { name: "テスト財布", openingBalance: 10000 }), account("a2", { name: "テスト投資", openingBalance: 5000, includeInUsable: false })];
  const list = [
    tx("a", { accountId: "a1", amount: 1000, date: "2026-08-10" }), // 支出
    tx("b", { type: "income", accountId: "a1", amount: 3000, date: "2026-09-25" }),
    tx("c", { type: "transfer", accountId: "a1", toAccountId: "a2", amount: 2000, fee: 100, categoryId: undefined, date: "2026-09-26" }),
    tx("d", { accountId: "a1", amount: 500, date: "2026-10-20" }),
    tx("e", { accountId: "a1", amount: 7777, date: "2025-01-01" }), // 3か月より前
    tx("f", { accountId: "a1", amount: 123, date: "2026-11-01" }), // 10月末より後
  ];
  const t = assetTrend(accounts, list, "2026-10", 3); // 8月・9月・10月
  const a1 = t.accounts.find((a) => a.id === "a1")!.values;
  const a2 = t.accounts.find((a) => a.id === "a2")!.values;
  assert.deepEqual(t.months, ["2026-08", "2026-09", "2026-10"]);
  assert.deepEqual(a1, [10000 - 7777 - 1000, 10000 - 7777 - 1000 + 3000 - 2100, 10000 - 7777 - 1000 + 3000 - 2100 - 500]);
  assert.deepEqual(a2, [5000, 7000, 7000]);
  assert.deepEqual(t.usable, a1); // 投資は使える資産に含めない
});

test("残高修正：期間内の回数・増減・資産ごとの回数", () => {
  const accounts = [account("a1", { name: "テスト財布" }), account("a2", { name: "テスト電子マネー" })];
  const list = [
    tx("a", { type: "adjustment", accountId: "a1", amount: 300 }),
    tx("b", { type: "adjustment", accountId: "a1", amount: -100 }),
    tx("c", { type: "adjustment", accountId: "a2", amount: -50 }),
    tx("d", { type: "adjustment", accountId: "a2", amount: -50, date: "2026-09-01" }),
    tx("e", { type: "adjustment", accountId: "a2", amount: -50, deletedAt: T0 }),
  ];
  const s = adjustmentStats(list, accounts, OCT);
  assert.deepEqual([s.count, s.up, s.down], [3, 300, 150]);
  assert.deepEqual(s.byAccount, [
    { id: "a1", name: "テスト財布", count: 2 },
    { id: "a2", name: "テスト電子マネー", count: 1 },
  ]);
});

test("速さ：架空の2万件で、集計が十分に速い", () => {
  const list: Transaction[] = [];
  for (let i = 0; i < 20000; i++) {
    list.push(
      tx(`m${i}`, {
        categoryId: ["c1", "c2", "c3"][i % 3],
        tag: (["daily", "satisfied", "regret"] as const)[i % 3],
        amount: (i % 3000) + 1,
        date: `2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
      }),
    );
  }
  const accounts = [account("a1")];
  const t0 = performance.now();
  categoryBreakdown(list, cats, "expense", { start: "2026-01-01", end: "2026-12-31" });
  moneyKindBreakdown(list, OCT, FIXED);
  tagSpendBreakdown(list, OCT, FIXED, buildInitialTags(T0));
  moneyKindTrend(list, "2026-10", FIXED);
  incomeExpenseTrend(list, "2026-10");
  categoryTrend(list, cats, "p1", "expense", "2026-10");
  assetTrend(accounts, list, "2026-10");
  weekBudgetBars([], list, "2026-10-26", new Map(), FIXED);
  monthBudgetBars([], list, "2026-10-26", new Map(), FIXED);
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `集計 ${ms}ms`);
});

test("比べる期間に記録が無いときは差を出さない（その分類だけ0円なら出す）", () => {
  const SEP = { start: "2026-09-01", end: "2026-09-30" };
  const AUG = { start: "2026-08-01", end: "2026-08-31" };
  const txs = [
    tx("oct", { date: "2026-10-05", amount: 3000, categoryId: "c3" }),
    tx("sep", { date: "2026-09-05", amount: 2000, categoryId: "c1" }),
    tx("sal", { type: "income", date: "2026-08-25", amount: 200000, categoryId: "i2" }),
  ];
  // 9月：支出の記録あり（趣味は0円）→ 差を出す
  assert.equal(hasKindRecords(txs, "expense", SEP), true);
  assert.notEqual(comparableBreakdown(txs, cats, "expense", SEP), null);
  // 8月：収入だけで、支出の記録は無い → 支出の差は出さない
  assert.equal(hasKindRecords(txs, "expense", AUG), false);
  assert.equal(comparableBreakdown(txs, cats, "expense", AUG), null);
  assert.notEqual(comparableBreakdown(txs, cats, "income", AUG), null);
  // 消した明細は数えない
  assert.equal(hasKindRecords([{ ...txs[1], deletedAt: T0 }], "expense", SEP), false);
  assert.equal(hasKindRecords(txs, "expense", OCT), true);
});

// ---- v1.3.0：前の期間との差を「同じ日まで」で比べる ----

test("今月を見ているとき、前月は同じ日まで（12/2なら11/1〜11/2）", () => {
  const r = previousComparisonRange(periodAround("month", "2026-12-02"), "2026-12-02");
  assert.deepEqual(r, { range: { start: "2026-11-01", end: "2026-11-02" }, sameDay: true });
  assert.equal(comparisonRangeLabel("month", r!.range), "前月：11/1〜11/2（今月と同じ日まで）");
});

test("前月に同じ日が無いときは前月の末日まで（3/31・5/31・うるう年の2月）", () => {
  assert.deepEqual(previousComparisonRange(periodAround("month", "2026-03-31"), "2026-03-31")?.range, { start: "2026-02-01", end: "2026-02-28" });
  assert.deepEqual(previousComparisonRange(periodAround("month", "2028-03-31"), "2028-03-31")?.range, { start: "2028-02-01", end: "2028-02-29" });
  assert.deepEqual(previousComparisonRange(periodAround("month", "2026-05-31"), "2026-05-31")?.range, { start: "2026-04-01", end: "2026-04-30" });
  // 1月は前の年の12月と比べる
  assert.deepEqual(previousComparisonRange(periodAround("month", "2027-01-15"), "2027-01-15")?.range, { start: "2026-12-01", end: "2026-12-15" });
});

test("今年を見ているとき、去年は1/1〜同じ日まで。去年に2/29が無ければ2/28まで", () => {
  const r = previousComparisonRange(periodAround("year", "2026-12-02"), "2026-12-02");
  assert.deepEqual(r, { range: { start: "2025-01-01", end: "2025-12-02" }, sameDay: true });
  assert.equal(comparisonRangeLabel("year", r!.range), "前年：2025年1/1〜12/2（今年と同じ日まで）");
  assert.deepEqual(previousComparisonRange(periodAround("year", "2028-02-29"), "2028-02-29")?.range, { start: "2027-01-01", end: "2027-02-28" });
  // うるう年の翌年の2/28に見たら、うるう年の2/28まで（2/29は入れない）
  assert.deepEqual(previousComparisonRange(periodAround("year", "2029-02-28"), "2029-02-28")?.range, { start: "2028-01-01", end: "2028-02-28" });
});

test("今日を含まない期間（過去の月・年）は、前の期間をまるごと比べる", () => {
  assert.deepEqual(previousComparisonRange(periodAround("month", "2026-11-10"), "2026-12-02"), { range: { start: "2026-10-01", end: "2026-10-31" }, sameDay: false });
  assert.deepEqual(previousComparisonRange(periodAround("year", "2025-06-01"), "2026-12-02"), { range: { start: "2024-01-01", end: "2024-12-31" }, sameDay: false });
});

test("週・任意の期間は差を出さない（null）", () => {
  assert.equal(previousComparisonRange(periodAround("week", "2026-12-02"), "2026-12-02"), null);
  assert.equal(previousComparisonRange({ kind: "custom", anchor: "", customStart: "2026-11-01", customEnd: "2026-12-02" }, "2026-12-02"), null);
});

test("同じ日までに切った範囲に記録が無ければ差を出さない（comparableBreakdown が null）", () => {
  const cats = [category("food")];
  const rows = [tx("late", { date: "2026-11-20", amount: 3000, categoryId: "food" })];
  const r = previousComparisonRange(periodAround("month", "2026-12-02"), "2026-12-02")!;
  assert.equal(comparableBreakdown(rows, cats, "expense", r.range), null);
  // 12月が終わってから12月を見ると、11月まるごとと比べるので差が出る
  const whole = previousComparisonRange(periodAround("month", "2026-12-15"), "2027-01-05")!;
  assert.notEqual(comparableBreakdown(rows, cats, "expense", whole.range), null);
});

test("給料日を基準に選んだ月と直前の区切りを求める", () => {
  const payday = { payday: 25, paydayHolidayShift: "none" } as const;
  const period = periodAround("month", "2026-12-07", undefined, "monday", payday);
  assert.deepEqual(summaryRange(period, "monday", payday), { start: "2026-11-25", end: "2026-12-24" });
  const trend = summaryTrendRanges(period, [], "monday", payday);
  assert.equal(trend.length, 12);
  assert.deepEqual(trend[11], { start: "2026-11-25", end: "2026-12-24" });
  const balances = assetTrendAt([account("a1", { openingBalance: 1000 })], [
    tx("last-day", { type: "expense", date: "2026-12-24", amount: 100 }),
    tx("next-payday", { type: "income", date: "2026-12-25", amount: 500 }),
  ], trend.map(({ end }) => end));
  assert.equal(balances.usable[11], 900);
  // v4.7.0：進行中の区切りは同じ経過日数で切る（12/7は11/25からの13日目 → 10/25〜11/6）
  assert.deepEqual(previousComparisonRange(period, "2026-12-07", "monday", payday), {
    range: { start: "2026-10-25", end: "2026-11-06" },
    sameDay: true,
    shortDays: 0,
  });
});

test("年のグラフには明細のある年と、選んだ年・見に行った年を出す（v4.8.0）", () => {
  const period = periodAround("year", "2026-12-07");
  const transactions = [tx("before", { date: "2024-12-05" }), tx("later", { date: "2027-01-01" }), tx("deleted", { date: "2022-01-01", deletedAt: T0 })];
  assert.deepEqual(summaryTrendRanges(period, transactions, "monday").map((r) => r.start.slice(0, 4)), ["2024", "2026"]);
  assert.deepEqual(summaryTrendRanges(period, transactions, "monday", undefined, ["2025", "2028"]).map((r) => r.start.slice(0, 4)), ["2024", "2025", "2026"]);
});

const starts = (w: ReturnType<typeof followTrendWindow>, txs: Transaction[] = [], payday?: { payday: number; paydayHolidayShift: "none" }) =>
  summaryTrendRanges(w.end, txs, "monday", payday, w.years).map((r) => r.start);

test("棒の並び：並びの中の期間を選んでも動かず、外へ出たときだけずれる", () => {
  const today = "2026-12-22";
  const first = followTrendWindow(null, periodAround("month", today), today, []);
  assert.equal(starts(first)[0], "2026-01-01");
  assert.equal(starts(first)[11], "2026-12-01");
  // 並びの中：同じものを返す
  assert.equal(followTrendWindow(first, periodAround("month", "2026-09-01"), today, []), first);
  assert.equal(followTrendWindow(first, periodAround("month", "2026-01-31"), today, []), first);
  // 前へ出た：選んだ月が左端
  const back = followTrendWindow(first, periodAround("month", "2025-12-10"), today, []);
  assert.equal(starts(back)[0], "2025-12-01");
  assert.equal(starts(back)[11], "2026-11-01");
  assert.equal(followTrendWindow(back, periodAround("month", "2026-05-01"), today, []), back);
  // 先へ出た：選んだ月が右端
  const next = followTrendWindow(first, periodAround("month", "2027-01-10"), today, []);
  assert.equal(starts(next)[11], "2027-01-01");
  // 週へ切り替えたら作り直す
  const week = followTrendWindow(next, periodAround("week", "2026-11-30"), today, []);
  assert.equal(starts(week)[11], "2026-12-21");
  assert.equal(followTrendWindow(week, periodAround("week", "2026-11-30"), today, []), week);
});

test("棒の並び：給料日区切りでも、過去へ出たら選んだ区切りが並びに入る", () => {
  const payday = { payday: 25, paydayHolidayShift: "none" } as const;
  const today = "2026-12-22";
  const first = followTrendWindow(null, periodAround("month", today, undefined, "monday", payday), today, [], "monday", payday);
  assert.equal(starts(first, [], payday)[11], "2026-11-25");
  const old = periodAround("month", "2025-06-01", undefined, "monday", payday);
  const back = followTrendWindow(first, old, today, [], "monday", payday);
  assert.equal(starts(back, [], payday)[0], "2025-05-25");
  assert.equal(followTrendWindow(back, old, today, [], "monday", payday), back);
});

test("棒の並び：明細の無い年も並びに入り、ほかの年を選んでも消えない", () => {
  const today = "2026-12-22";
  const txs = [tx("a", { date: "2024-05-01" }), tx("b", { date: "2026-05-01" })];
  const first = followTrendWindow(null, periodAround("year", today), today, txs);
  assert.deepEqual(starts(first, txs), ["2024-01-01", "2026-01-01"]);
  const y2027 = followTrendWindow(first, periodAround("year", "2027-01-01"), today, txs);
  assert.deepEqual(starts(y2027, txs), ["2024-01-01", "2026-01-01", "2027-01-01"]);
  const again = followTrendWindow(y2027, periodAround("year", "2024-01-01"), today, txs);
  assert.equal(again.end, y2027.end);
  assert.deepEqual(starts(again, txs), ["2024-01-01", "2026-01-01", "2027-01-01"]);
  const y2025 = followTrendWindow(again, periodAround("year", "2025-01-01"), today, txs);
  assert.deepEqual(starts(y2025, txs), ["2024-01-01", "2025-01-01", "2026-01-01", "2027-01-01"]);
});

test("棒の並び：13年以上の記録で古い年へ戻っても、選んだ年が並びに入る", () => {
  const today = "2026-12-22";
  const txs = Array.from({ length: 20 }, (_, i) => tx(`y${i}`, { date: `${2007 + i}-03-01` }));
  const first = followTrendWindow(null, periodAround("year", today), today, txs);
  assert.equal(starts(first, txs)[0], "2015-01-01");
  const old = periodAround("year", "2010-01-01");
  const back = followTrendWindow(first, old, today, txs);
  assert.equal(starts(back, txs)[0], "2010-01-01");
  assert.equal(followTrendWindow(back, old, today, txs), back);
});

test("棒の並び：任意の期間は、その期間で終わる並び", () => {
  const custom = { kind: "custom", anchor: "", customStart: "2026-10-05", customEnd: "2026-10-20" } as const;
  const w = followTrendWindow(null, custom, "2026-12-22", []);
  assert.equal(w.end, custom);
  assert.equal(followTrendWindow(w, custom, "2026-12-22", []), w);
});

test("集計の＋の日付：単日はその日、今日を含めば今日、過去だけ・未来だけは選んでもらう", () => {
  const today = "2026-12-22";
  assert.equal(summaryEntryDate({ start: "2026-12-05", end: "2026-12-05" }, today), "2026-12-05");
  assert.equal(summaryEntryDate({ start: "2026-12-01", end: "2026-12-31" }, today), today);
  assert.equal(summaryEntryDate({ start: "2026-11-01", end: "2026-11-30" }, today), null);
  assert.equal(summaryEntryDate({ start: "2027-01-01", end: "2027-12-31" }, today), null);
  assert.equal(summaryEntryDate({ start: "", end: "" }, today), today);
});

// ---- v4.7.0：給料日区切りの進行中は、同じ経過日数で前の区切りと比べる ----

const PAY_NONE = { payday: 25, paydayHolidayShift: "none" as const };
const paydayPeriod = (day: string, s: { payday: number; paydayHolidayShift: "none" | "before" | "after" } = PAY_NONE) => periodAround("month", day, undefined, "monday", s);
const prevCut = (day: string, today: string, s: { payday: number; paydayHolidayShift: "none" | "before" | "after" } = PAY_NONE) => previousComparisonRange(paydayPeriod(day, s), today, "monday", s);

test("給料日区切りの初日は、前の区切りの初日の1日だけと比べる", () => {
  const r = prevCut("2026-03-25", "2026-03-25");
  assert.deepEqual(r, { range: { start: "2026-02-25", end: "2026-02-25" }, sameDay: true, shortDays: 0 });
  assert.equal(comparisonRangeLabel("payday", r!.range, r!.shortDays), "前の区切り：2/25〜2/25（同じ日数まで）");
});

test("給料日区切りの途中は、今日を含む経過日数で前の区切りを切る（4/3は10日目→2/25〜3/6）", () => {
  const r = prevCut("2026-04-03", "2026-04-03");
  assert.deepEqual(r, { range: { start: "2026-02-25", end: "2026-03-06" }, sameDay: true, shortDays: 0 });
  assert.equal(comparisonRangeLabel("payday", r!.range, r!.shortDays), "前の区切り：2/25〜3/6（同じ日数まで）");
});

test("前の区切りと同じ長さに届いただけの日は、足りない日数を出さない", () => {
  // 今回 3/25〜4/24（31日）、前回 2/25〜3/24（28日）。4/21は28日目
  const r = prevCut("2026-04-21", "2026-04-21");
  assert.deepEqual(r, { range: { start: "2026-02-25", end: "2026-03-24" }, sameDay: true, shortDays: 0 });
  assert.equal(comparisonRangeLabel("payday", r!.range, r!.shortDays), "前の区切り：2/25〜3/24（同じ日数まで）");
});

test("前の区切りの長さを超えた日は、前の区切りの末日までで、足りない日数を添える", () => {
  const r22 = prevCut("2026-04-22", "2026-04-22");
  assert.deepEqual(r22, { range: { start: "2026-02-25", end: "2026-03-24" }, sameDay: true, shortDays: 1 });
  const r23 = prevCut("2026-04-23", "2026-04-23");
  assert.deepEqual(r23, { range: { start: "2026-02-25", end: "2026-03-24" }, sameDay: true, shortDays: 2 });
  assert.equal(comparisonRangeLabel("payday", r23!.range, r23!.shortDays), "前の区切り：2/25〜3/24（最後まで・2日短い）");
  // 区切りの最終日（31日目）は3日短い
  assert.equal(prevCut("2026-04-24", "2026-04-24")?.shortDays, 3);
});

test("終わった給料日区切りは、前の区切りの全体と比べる（注記なし）", () => {
  // 今回が長い：3/25〜4/24 を 4/25 以降に見る
  assert.deepEqual(prevCut("2026-03-25", "2026-04-25"), { range: { start: "2026-02-25", end: "2026-03-24" }, sameDay: false });
  // 今回が短い：2/25〜3/24 を 3/25 以降に見る → 前回 1/25〜2/24 の31日全体
  assert.deepEqual(prevCut("2026-03-01", "2026-03-25"), { range: { start: "2026-01-25", end: "2026-02-24" }, sameDay: false });
  // 先の区切りを見ているとき（今日を含まない）も全体
  assert.deepEqual(prevCut("2026-05-01", "2026-04-03"), { range: { start: "2026-03-25", end: "2026-04-24" }, sameDay: false });
});

test("休日で前後した給料日は、調整後の実際の給料日から数える", () => {
  // 2026-04-25 は土曜。前の平日 → 4/24（金）が初日。前回は 3/25〜4/23
  const before = { payday: 25, paydayHolidayShift: "before" as const };
  assert.deepEqual(prevCut("2026-04-24", "2026-04-24", before)?.range, { start: "2026-03-25", end: "2026-03-25" });
  assert.deepEqual(prevCut("2026-04-30", "2026-04-30", before)?.range, { start: "2026-03-25", end: "2026-03-31" });
  // 前回の初日が前にずれた区切り：2026-07-25 は土曜 → 7/24。今回 8/25〜、8/27は3日目 → 7/24〜7/26
  assert.deepEqual(prevCut("2026-08-27", "2026-08-27", before)?.range, { start: "2026-07-24", end: "2026-07-26" });
  // 後の平日 → 4/27（月）が初日。4/25・4/26はまだ前の区切り（3/25〜4/26）の中
  const after = { payday: 25, paydayHolidayShift: "after" as const };
  assert.deepEqual(prevCut("2026-04-27", "2026-04-27", after)?.range, { start: "2026-03-25", end: "2026-03-25" });
  assert.deepEqual(prevCut("2026-04-26", "2026-04-26", after), { range: { start: "2026-02-25", end: "2026-03-24" }, sameDay: true, shortDays: 5 });
});

test("年をまたぐ区切りも経過日数で数える（1/10は12/25からの17日目→11/25〜12/11）", () => {
  assert.deepEqual(prevCut("2027-01-10", "2027-01-10"), { range: { start: "2026-11-25", end: "2026-12-11" }, sameDay: true, shortDays: 0 });
});

test("うるう年の2/29も1日として数える", () => {
  // 今回 2028-02-25〜、3/24は29日目（2/25〜2/29で5日）。前回 1/25〜2/24 → 1/25〜2/22
  assert.deepEqual(prevCut("2028-03-24", "2028-03-24")?.range, { start: "2028-01-25", end: "2028-02-22" });
  // 前回 2/25〜3/24 は29日（2/29を含む）。4/22は29日目で届いただけ、4/23は1日短い
  assert.deepEqual(prevCut("2028-04-22", "2028-04-22"), { range: { start: "2028-02-25", end: "2028-03-24" }, sameDay: true, shortDays: 0 });
  assert.equal(prevCut("2028-04-23", "2028-04-23")?.shortDays, 1);
});

test("切った前回の範囲に記録が無ければ差を出さない／今回側は先の日付の明細も含む", () => {
  const rows = [
    tx("prevLate", { type: "expense", amount: 3000, categoryId: "c1", date: "2026-03-10" }),
    tx("now", { type: "expense", amount: 1000, categoryId: "c1", date: "2026-04-01" }),
    tx("future", { type: "expense", amount: 500, categoryId: "c1", date: "2026-04-20" }),
  ];
  // 4/3（10日目）の前回は 2/25〜3/6。3/10の記録は入らない → 差を出さない
  const cut = prevCut("2026-04-03", "2026-04-03")!;
  assert.equal(comparableBreakdown(rows, cats, "expense", cut.range), null);
  // 4/16（23日目）の前回は 2/25〜3/19。3/10が入る
  const later = prevCut("2026-04-16", "2026-04-16")!;
  assert.equal(comparableBreakdown(rows, cats, "expense", later.range)?.total, 3000);
  // 今回側は区切りの全体（3/25〜4/24）。今日より先の 4/20 の明細も合計に入り、差もこの合計から出す
  const current = categoryBreakdown(rows, cats, "expense", summaryRange(paydayPeriod("2026-04-16"), "monday", PAY_NONE));
  assert.equal(current.total, 1500);
});

test("暦月・暦年の比べ方は給料日区切りの変更で変わらない", () => {
  assert.deepEqual(previousComparisonRange(periodAround("month", "2026-04-03"), "2026-04-03"), { range: { start: "2026-03-01", end: "2026-03-03" }, sameDay: true });
  assert.deepEqual(previousComparisonRange(periodAround("month", "2026-03-10"), "2026-04-03"), { range: { start: "2026-02-01", end: "2026-02-28" }, sameDay: false });
  assert.equal(comparisonRangeLabel("month", { start: "2026-03-01", end: "2026-03-03" }), "前月：3/1〜3/3（今月と同じ日まで）");
  // 週・任意は差の範囲を持たない
  assert.equal(previousComparisonRange(periodAround("week", "2026-04-03"), "2026-04-03", "monday", PAY_NONE), null);
});
