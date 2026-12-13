import assert from "node:assert/strict";
import test from "node:test";
import type { BudgetSettings } from "../src/budgetLogic.js";
import { OUTLOOK_LENGTHS, buildOutlook, firstOutlookWarning, completedWeeks, fixedEstimate, futurePeriods, median, pastPeriods, payrollIncomeBetween, periodLabel, scaleWeekly, summarizeOutlook, variableEstimate } from "../src/outlookLogic.js";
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
  // 変動費の見込みに入れないもの：繰り返しから作られた支出・予定出費に結んだ支出・給料明細の控除・立替（自分の分0円）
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
  for (const c of o.columns) assert.equal(c.closing, c.openAssets + c.income - c.fixed - c.variable - c.special);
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

test("変動費は取り置き払いを含め、繰り返し・予定出費・控除・立替を除く。固定費は月額で推定", () => {
  const d = sample();
  const v = variableEstimate(d, "2026-10-26", "monday");
  assert.equal(v.weeks, 8);
  assert.equal(v.daily, 56000);
  assert.equal(v.fromReserve, 10000); // 8週のうち5週が 2,000
  assert.equal(v.perWeek, 9000);
  const f = fixedEstimate(d, "2026-10-26", S);
  assert.equal(f.periods, 3);
  assert.equal(f.monthly.get("fix"), 5600);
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
  assert.equal(c0.fixedEstimate, 0); // 同じ分類の登録済み家賃が月額を上回る
  assert.equal(c0.fixed, 80000); // 家賃 10/27
  assert.equal(c0.variableEstimate, 38571); // 9,000 ÷7 × 30
  assert.equal(c0.variable, 38571 + 3000 + 4000); // 弁当の繰り返し 11/1・先の日付 11/3
  assert.equal(c0.special, 3000);
  assert.equal(c0.net, 10000 - 80000 - 45571 - 3000);
  assert.equal(c0.closing, c0.openAssets + c0.net);
  // 次の区切り 11/25〜12/24
  assert.equal(c1.openAssets, c0.closing);
  assert.equal(c1.income, 240000); // 手取り 300,000 − 60,000
  assert.equal(c1.fixed, 80000 + 5000);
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

const calendar: BudgetSettings = { ...S, budgetMonthBoundary: "calendar" };
function history(): OutlookData {
  return { ...emptyData(), accounts: sample().accounts, categories: sample().categories,
    transactions: ["09","10","11"].map(m => tx(m, { date: "2026-" + m + "-01", categoryId: "fix", amount: 80000 })) };
}

test("月払いの固定費は支払い前・一部・全額・先の明細・繰り返し移行で一度だけ", () => {
  const d = history();
  const forecast = () => buildOutlook(d, calendar, "2026-12-14", 3).columns;
  assert.deepEqual(forecast().map(c => c.fixed), [80000,80000,80000]);
  d.transactions.push(tx("paid", {date:"2026-12-01", categoryId:"fix", amount:30000}));
  assert.equal(forecast()[0].fixed, 50000);
  d.transactions.push(tx("rest", {date:"2026-12-02", categoryId:"fix", amount:50000}));
  assert.deepEqual(forecast().map(c => c.fixed), [0,80000,80000]);
  d.transactions.push(tx("next", {date:"2027-01-01", categoryId:"fix", amount:80000}));
  assert.equal(forecast()[1].fixedEstimate, 0);
  d.recurrings = [{...rent, startDate:"2027-02-27", generatedThrough:undefined}];
  assert.equal(forecast()[2].fixed, 80000);
});

test("週の支出合計は取り置き払いに変えても同じ。空白週と記録のある0円週を区別", () => {
  const d = history();
  d.transactions = WEEKS.map((date,i) => tx(String(i), {date, categoryId:"var", type:i<6?"expense":"income", amount:10000}));
  const estimate = () => variableEstimate(d, "2026-10-26", "monday");
  assert.equal(estimate().perWeek, 10000);
  d.reserveMoves = d.transactions.slice(3,6).map(t => ({id:"s"+t.id, createdAt:T0, updatedAt:T0, deletedAt:null, kind:"spend", reserveId:"r", amount:10000, txId:t.id, date:t.date}));
  assert.equal(scaleWeekly(estimate().perWeek,28),40000);
  d.transactions = d.transactions.slice(0,2);
  assert.equal(estimate().weeks,2);
  assert.equal(estimate().perWeek,10000);
});

test("立替は前期初日から今日まで。同じ相手でも古い分・部分返金・未来の返金を重複させない", () => {
  const d = history();
  d.transactions = ["2026-10-31","2026-11-01","2026-12-14","2026-12-15"].map((date,i) =>
    tx(String(i),{date,amount:10000,reimbursement:{counterparty:"テスト",amount:10000}}));
  d.transactions.push(tx("a",{type:"income",date:"2026-12-10",amount:3000,settles:{txId:"1"}}),
    tx("b",{type:"income",date:"2027-01-10",amount:10000,settles:{txId:"2"}}));
  const [now,next] = buildOutlook(d,calendar,"2026-12-14",3).columns;
  assert.equal(buildOutlook(d,calendar,"2026-12-14",3).excludedReimb,10000);
  assert.equal(now.reimbIncome,7000);
  assert.equal(next.income,10000);
});

test("固定費は分類ごとに同じ分類の繰り返しを含め、対象外の資産と給与控除を除く", () => {
  const d = history();
  for (const t of [...d.transactions]) {
    d.transactions.push({ ...t, id:"r"+t.id, recurringId:"r", amount:10000 },
      { ...t, id:"out"+t.id, accountId:"a3" }, { ...t, id:"pay"+t.id, payrollId:"p" });
  }
  d.recurrings = [{ ...rent, template:{ ...rent.template, amount:10000 }, startDate:"2026-12-27", generatedThrough:undefined }];
  const o = buildOutlook(d, calendar, "2026-12-14", 3);
  assert.deepEqual(o.columns.map(c => c.fixedEstimate), [80000,80000,80000]);
  assert.equal(o.columns[0].fixed,90000);
});

test("固定費の履歴は途中の月を除外。解約後は0円の月が過半数になると消える", () => {
  const d = history();
  for (const [i,date] of ["2026-09-20","2026-10-20","2026-11-20"].entries()) {
    assert.equal(fixedEstimate(d,date,calendar).periods,i);
  }
  assert.equal(fixedEstimate(d,"2027-01-14",calendar).monthly.get("fix"),80000);
  assert.equal(fixedEstimate(d,"2027-02-14",calendar).monthly.has("fix"),false);
  d.transactions[0].date = "2026-09-02";
  assert.equal(fixedEstimate(d,"2026-12-14",calendar).periods,2);
});

test("変動費の対象外口座は除外。週ごとの合計から出すと内訳の中央値の和より小さくなる例", () => {
  const d = history();
  d.transactions = WEEKS.map((date,i) => tx(String(i),{date,categoryId:"var",amount:i<2?20000:10000}));
  d.transactions.push(...WEEKS.map(date=>tx(date,{date,categoryId:"var",accountId:"a3",amount:30000})));
  d.reserveMoves = d.transactions.slice(0,5).map(t=>({id:"s"+t.id,createdAt:T0,updatedAt:T0,deletedAt:null,kind:"spend",reserveId:"r",txId:t.id,date:t.date,amount:10000}));
  assert.equal(variableEstimate(d,"2026-10-26","monday").perWeek,10000);
});

test("空白週はさかのぼって穴埋めしない。記録のある0円週は残す", () => {
  const d = history();
  d.transactions = [
    tx("old",{date:"2026-08-01",amount:90000}),
    tx("v",{date:WEEKS[1],amount:10000,categoryId:"var"}),
    tx("i",{date:WEEKS[2],type:"income",amount:20000}),
    tx("gone",{date:WEEKS[3],deletedAt:T0}),
  ];
  const v = variableEstimate(d,"2026-10-26","monday");
  assert.deepEqual([v.weeks,v.skipped,v.perWeek],[2,6,5000]);
});

test("固定費は他分類の登録額と相殺しない。月額以上の登録は実額を優先", () => {
  const d = history();
  d.categories.push(category("other",{costType:"fixed"}));
  d.transactions.push(tx("future",{date:"2026-12-20",categoryId:"other",amount:120000}));
  assert.equal(buildOutlook(d,calendar,"2026-12-14",3).columns[0].fixed,200000);
  d.transactions[3].categoryId="fix";
  assert.equal(buildOutlook(d,calendar,"2026-12-14",3).columns[0].fixed,120000);
});

test("月末が翌営業日に動いても支払いは実日だけ。見通しの最終月にも補わない", () => {
  const d = history();
  d.recurrings = [{ ...rent, startDate:"2026-12-31", generatedThrough:undefined,
    rule:{every:"month",day:"last"}, holidayShift:"after" }];
  const columns = buildOutlook(d,calendar,"2026-12-14",6).columns;
  assert.deepEqual(columns.slice(0,4).map(c=>c.fixed),[80000,0,80000,160000]);
  assert.equal(columns[2].fixedItems[0].date,"2027-02-01");
  assert.equal(buildOutlook(d,calendar,"2026-11-14",3).columns[2].fixed,0);
});

test("元日分の前倒しは生成の前後とも1月の見込みに足さない", () => {
  const d = history();
  d.recurrings = [{ ...rent, startDate:"2026-12-01", generatedThrough:"2026-12-01",
    rule:{every:"month",day:1}, holidayShift:"before" }];
  d.transactions.push(tx("dec",{date:"2026-12-01",categoryId:"fix",amount:80000,recurringId:rent.id}));
  const [dec,jan] = buildOutlook(d,calendar,"2026-12-14",3).columns;
  assert.equal(dec.fixed,80000);
  assert.equal(jan.fixed,0);
  d.recurrings[0].generatedThrough="2027-01-01";
  d.transactions.push(tx("jan",{date:dec.fixedItems[0].date,categoryId:"fix",amount:80000,recurringId:rent.id}));
  assert.equal(buildOutlook(d,calendar,"2027-01-06",3).columns[0].fixed,0);
});

test("自動の繰り返しだけの4週は除く。手入力の収入があれば残す", () => {
  const d = history();
  d.transactions = WEEKS.map((date,i)=>tx(String(i),{date,amount:10000,categoryId:"var",recurringId:i<4?undefined:"auto"}));
  const estimate = () => variableEstimate(d,"2026-10-26","monday");
  assert.equal(estimate().perWeek,10000);
  assert.equal(estimate().weeks,4);
  d.transactions.push(tx("i",{date:WEEKS[7],type:"income"}));
  assert.equal(estimate().weeks,5);
});

test("先の防衛資金割れを後の赤字で隠さない。同額は注意なし", () => {
  const columns = buildOutlook(history(),calendar,"2026-12-14",3).columns;
  const rows = columns.map((c,i)=>({...c,closing:[100000,80000,-10000][i],belowFund:i>0}));
  assert.equal(firstOutlookWarning(rows),rows[1]);
  assert.equal(firstOutlookWarning(rows.slice(0,1)),undefined);
  assert.equal(firstOutlookWarning(rows.slice(2)),rows[2]);
});

test("分類別に登録額と不足分を表示。合計は見込みと一致", () => {
  const d = history();
  d.transactions.push(tx("part",{date:"2026-12-10",amount:30000,categoryId:"fix"}));
  const c = buildOutlook(d,calendar,"2026-12-14",3).columns[0];
  assert.deepEqual(c.fixedBreakdown,[{id:"fix",label:d.categories[0].name,monthly:80000,covered:30000,amount:50000}]);
  assert.equal(c.fixedEstimate,c.fixedBreakdown.reduce((a,x)=>a+x.amount,0));
});

test("給料日始まりの25日が日曜。前倒し分は前期に実額、次期に追加なし", () => {
  const d = history();
  d.transactions = ["01","02","03"].map(m => tx(m,{date:"2027-"+m+"-01",categoryId:"fix",amount:80000}));
  d.recurrings = [{ ...rent, startDate:"2027-03-25", generatedThrough:undefined,
    rule:{every:"month",day:25}, holidayShift:"before" }];
  const [march,april] = buildOutlook(d,{...S,paydayHolidayShift:"none"},"2027-03-25",3).columns;
  assert.equal(march.fixed,160000);
  assert.equal(march.fixedItems[1].date,"2027-04-23");
  assert.equal(april.fixed,0);
});
