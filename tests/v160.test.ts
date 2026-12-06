// v1.6.0：お金の種類・気持ちのタグ・分類の月の目安・収入の行き先（すべて架空データ）
import assert from "node:assert/strict";
import test from "node:test";
import { buildBackup, parseBackup, validateBackup } from "../src/backup.js";
import { categoryTargetRows, summarizeHome, variableAmount, variableSpent } from "../src/budgetLogic.js";
import type { BudgetData, BudgetSettings } from "../src/budgetLogic.js";
import { costTypeOf, fixedCategoryIds } from "../src/categoryLogic.js";
import { defaultSettings } from "../src/constants.js";
import { incomeDestination } from "../src/destinationLogic.js";
import { buildSeedCategories, seedCategoryId } from "../src/seedCategories.js";
import { spendByTx } from "../src/reserveLogic.js";
import { expenseKeyOf, tagBreakdown } from "../src/summaryLogic.js";
import type { ReserveMove } from "../src/types.js";
import { T0, account, category, emptyData, sampleData, tx } from "./fixtures.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const cats = [
  category("pF", { name: "食" }),
  category("cMeal", { parentId: "pF", name: "食費", costType: "variable", monthlyTarget: 30000 }),
  category("cHobby", { parentId: "pF", name: "趣味", costType: "variable", monthlyTarget: 10000 }),
  category("cDaily", { parentId: "pF", name: "日用品", costType: "variable" }),
  category("cRent", { parentId: "pF", name: "家賃", costType: "fixed" }),
  category("cTax", { parentId: "pF", name: "税", costType: "fixed", monthlyTarget: 5000 }),
  category("cPay", { kind: "income", parentId: "pI", name: "給料", tagMode: "none" }),
];
const fixed = fixedCategoryIds(cats);
const OCT = { start: "2026-10-01", end: "2026-10-31" };

test("お金の種類：初めからある分類は決めてある（家賃・通信・保険・税金＝固定費、食費・日用品＝変動費）", () => {
  const seeds = buildSeedCategories();
  const byId = new Map(seeds.map((c) => [c.id, c]));
  for (const [parent, child] of [["住まい", "家賃"], ["通信費", "携帯・ネット"], ["保険", "保険"], ["税金", "税金"]]) {
    assert.equal(byId.get(seedCategoryId("expense", parent, child))?.costType, "fixed", `${parent}/${child}`);
  }
  for (const [parent, child] of [["食費", "食料品"], ["日用品", "日用品"]]) {
    assert.equal(byId.get(seedCategoryId("expense", parent, child))?.costType, "variable", `${parent}/${child}`);
  }
  // 収入の分類には種類を持たせない
  assert.equal(byId.get(seedCategoryId("income", "給与", "給与"))?.costType, undefined);
});

test("古い分類（costType なし）は、タグの設定から決める：タグなし→固定費、それ以外→変動費", () => {
  assert.equal(costTypeOf(category("a", { tagMode: "none" })), "fixed");
  assert.equal(costTypeOf(category("b", { tagMode: "defaultDaily" })), "variable");
  assert.equal(costTypeOf(category("c", { tagMode: "mustChoose" })), "variable");
});

test("変動費の数え方：種類が変動費の分類の支出。控除・固定費の分類は入れない。立替分と取り置きから払った分は除く", () => {
  const txs = [
    tx("a", { categoryId: "cMeal", amount: 1000 }), // タグが無くても変動費
    tx("b", { categoryId: "cDaily", amount: 2000, tag: "regret", reimbursement: { counterparty: "テスト", amount: 500 } }), // 1,500
    tx("c", { categoryId: "cHobby", amount: 3000, reserveId: "rs1" }), // 取り置きから 2,000 → 1,000
    tx("d", { categoryId: "cRent", amount: 9000, tag: "daily" }), // 固定費（タグが日常でも）
    tx("e", { categoryId: "cMeal", amount: 7000, payrollId: "p1" }), // 給料明細の控除
    tx("f", { categoryId: "cMeal", amount: 800, deletedAt: T0 }),
    tx("g", { type: "income", categoryId: "cPay", amount: 5000 }),
  ];
  const spent = spendByTx([{ id: "m1", createdAt: T0, updatedAt: T0, deletedAt: null, reserveId: "rs1", kind: "spend", amount: 2000, date: "2026-10-01", txId: "c" } as ReserveMove]);
  assert.equal(variableSpent(txs, OCT, spent, fixed), 1000 + 1500 + 1000);
  assert.equal(variableAmount(txs[4], spent, fixed), 0);
});

test("集計のタグ別：固定費と控除は分類・給料明細で決める（タグでは決めない）。付けない・日常は同じ行", () => {
  const txs = [
    tx("a", { categoryId: "cMeal", amount: 100 }),
    tx("b", { categoryId: "cMeal", amount: 200, tag: "daily" }),
    tx("c", { categoryId: "cMeal", amount: 400, tag: "satisfied" }),
    tx("d", { categoryId: "cMeal", amount: 800, tag: "regret" }),
    tx("e", { categoryId: "cRent", amount: 1600, tag: "regret" }),
    tx("f", { categoryId: "cTax", amount: 3200, payrollId: "p1" }),
  ];
  assert.equal(expenseKeyOf(txs[4], fixed), "fixed");
  assert.equal(expenseKeyOf(txs[5], fixed), "deduction");
  const b = tagBreakdown(txs, OCT, fixed);
  assert.deepEqual(b.rows.map((r) => [r.tag, r.amount]), [["daily", 300], ["satisfied", 400], ["regret", 800], ["fixed", 1600], ["deduction", 3200]]);
});

test("分類の目安：払った出どころを問わず数え、立替分・控除を除く。大分類行は目安なしの小分類も数える", () => {
  const txs = [
    tx("a", { categoryId: "cMeal", amount: 6000 }), // 20%
    tx("b", { categoryId: "cHobby", amount: 5000, reserveId: "rs1" }), // 取り置きから払った分も入る 50%
    tx("c", { categoryId: "cHobby", amount: 2000, reimbursement: { counterparty: "テスト", amount: 500 } }), // 1,500 → 6,500
    tx("d", { categoryId: "cMeal", amount: 9000, payrollId: "p1" }), // 控除は数えない
    tx("e", { categoryId: "cDaily", amount: 4000 }), // 目安なし
    tx("f", { categoryId: "cMeal", amount: 700, date: "2026-11-02" }), // 期間の外
  ];
  const rows = categoryTargetRows(txs, cats, OCT);
  assert.deepEqual(rows.map((r) => [r.name, r.spent, r.target]), [["食", 16500, 45000]]);
  assert.deepEqual(rows[0].children?.map((r) => [r.name, r.spent, r.target]), [["食費", 6000, 30000], ["趣味", 6500, 10000], ["税", 0, 5000]]);
  assert.deepEqual(categoryTargetRows(txs, cats.map((c) => ({ ...c, monthlyTarget: undefined })), OCT), []); // 目安が1つも無ければ空
});

const S: BudgetSettings = { payday: 25, paydayHolidayShift: "before", defenseFund: 100000, budgetMonthBoundary: "calendar" };

test("ホームの数字に分類の目安が入る（今月の区切りの中。目安がなければ空）", () => {
  const d = emptyData();
  const home: BudgetData = { ...d, accounts: [account("a1", { openingBalance: 500000 })], categories: cats, transactions: [tx("a", { date: "2026-10-12", categoryId: "cMeal", amount: 4000 })] };
  const h = summarizeHome(home, [], S, "2026-10-20");
  assert.deepEqual(h.targets.map((t) => [t.name, t.spent]), [["食", 4000]]);
  const none = summarizeHome({ ...home, categories: cats.map((c) => ({ ...c, monthlyTarget: undefined })) }, [], S, "2026-10-20");
  assert.deepEqual(none.targets, []);
});

test("収入の行き先：額面＝100%。控除｜固定費｜変動費（目安の分類ごと）｜その他の変動費｜取り置き・貯金｜残り。手取りの位置", () => {
  const txs = [
    tx("i1", { type: "income", categoryId: "cPay", amount: 100000, date: "2026-10-25", payrollId: "p1" }),
    tx("d1", { categoryId: "cTax", amount: 10000, date: "2026-10-25", payrollId: "p1" }), // 控除 10%
    tx("f1", { categoryId: "cRent", amount: 30000 }), // 固定費 30%
    tx("v1", { categoryId: "cMeal", amount: 12000 }), // 目安のある分類 12%
    tx("v2", { categoryId: "cDaily", amount: 3000 }), // その他の変動費 3%
    tx("v3", { categoryId: "cHobby", amount: 5000, reserveId: "rs1" }), // 取り置きから払った分も数える 5%
    tx("t1", { type: "transfer", categoryId: undefined, accountId: "a1", toAccountId: "inv", amount: 10000 }), // 含めない資産へ 10%
  ];
  const accounts = [account("a1"), account("inv", { includeInUsable: false })];
  const dest = incomeDestination({ transactions: txs, categories: cats, accounts, reserveMoves: [] }, OCT)!;
  assert.equal(dest.gross, 100000);
  assert.equal(dest.takeHome, 90000);
  assert.equal(dest.basis, "gross");
  assert.equal(dest.base, 100000);
  assert.equal(dest.baseLine, 1);
  assert.deepEqual(
    dest.segments.map((s) => [s.key, s.label, s.amount]),
    [["deduction", "控除", 10000], ["fixed", "固定費", 30000], ["variable", "食費", 12000], ["variable", "趣味", 5000], ["other", "その他の変動費", 3000], ["savings", "取り置き・貯金", 10000], ["remaining", "残り", 30000]],
  );
  assert.equal(dest.segments.reduce((s, g) => s + g.ratio, 0), 1);
  assert.equal(dest.over, 0);
  for (const segment of dest.segments.filter((item) => item.key !== "remaining")) {
    assert.equal(segment.details.reduce((sum, item) => sum + item.amount, 0), segment.amount);
    assert.ok(segment.details.every((item) => item.amount !== 0 && item.baseRatio === item.amount / dest.gross));
  }
  assert.deepEqual(dest.segments.find((item) => item.key === "deduction")?.details.map((item) => item.label), ["税"]);
});

test("収入の行き先：給料明細を使っていない（控除が無い）期間は手取り＝100%。収入が無い期間は出さない。こえたら over", () => {
  const txs = [tx("i1", { type: "income", categoryId: "cPay", amount: 50000 }), tx("v1", { categoryId: "cDaily", amount: 20000 })];
  const dest = incomeDestination({ transactions: txs, categories: cats, accounts: [], reserveMoves: [] }, OCT)!;
  assert.equal(dest.deduction, 0);
  assert.equal(dest.takeHome, dest.gross);
  assert.equal(dest.baseLine, 1);
  assert.deepEqual(dest.segments.map((s) => [s.key, s.label]), [["other", "変動費"], ["remaining", "残り"]]); // 目安の分類が無ければ「変動費」1つ
  assert.equal(incomeDestination({ transactions: [], categories: cats, accounts: [], reserveMoves: [] }, OCT), null);
  const over = incomeDestination({ transactions: [txs[0], tx("v9", { categoryId: "cDaily", amount: 80000 })], categories: cats, accounts: [], reserveMoves: [] }, OCT)!;
  assert.equal(over.over, 30000);
  assert.equal(over.segments.some((s) => s.key === "remaining"), false);
  assert.equal(Math.round(over.segments.reduce((s, g) => s + g.ratio, 0) * 1e9) / 1e9, 1);
  assert.equal(over.usedRatio, 1.6); // 数字は 100% をこえる（160%）
  assert.equal(over.baseLine, 50000 / 80000); // 帯は合計の幅にし、収入の位置に線
  assert.equal(over.segments[0].baseRatio, 1.6);
});

test("収入の行き先（v1.10.0）：手取り＝100%。控除の行は出さず、割合は手取りに対して。こえたら 100% をこえる", () => {
  const txs = [
    tx("i1", { type: "income", categoryId: "cPay", amount: 100000, date: "2026-10-25", payrollId: "p1" }),
    tx("d1", { categoryId: "cTax", amount: 20000, date: "2026-10-25", payrollId: "p1" }),
    tx("f1", { categoryId: "cRent", amount: 24000 }), // 手取り 80,000 の 30%
    tx("v2", { categoryId: "cDaily", amount: 16000 }),
  ];
  const data = { transactions: txs, categories: cats, accounts: [], reserveMoves: [] };
  const dest = incomeDestination(data, OCT, undefined, "takeHome")!;
  assert.equal(dest.basis, "takeHome");
  assert.equal(dest.base, 80000);
  assert.equal(dest.segments.some((s) => s.key === "deduction"), false);
  assert.deepEqual(dest.segments.map((s) => [s.key, s.amount, s.baseRatio]), [["fixed", 24000, 0.3], ["other", 16000, 0.2], ["remaining", 40000, 0.5]]);
  assert.equal(dest.segments.find((s) => s.key === "fixed")!.details[0].baseRatio, 0.3);
  // 額面では 控除 20%・家賃 24%
  const gross = incomeDestination(data, OCT, undefined, "gross")!;
  assert.deepEqual(gross.segments.map((s) => [s.key, s.baseRatio]), [["deduction", 0.2], ["fixed", 0.24], ["other", 0.16], ["remaining", 0.4]]);
  // こえたとき：手取り 80,000 に対して 100,000 使った＝125%
  const over = incomeDestination({ ...data, transactions: [...txs, tx("v3", { categoryId: "cDaily", amount: 60000 })] }, OCT, undefined, "takeHome")!;
  assert.equal(over.over, 20000);
  assert.equal(over.usedRatio, 1.25);
  assert.equal(over.baseLine, 0.8);
  // 手取りが 0 以下なら出さない
  assert.equal(incomeDestination({ ...data, transactions: [txs[0], tx("d9", { categoryId: "cTax", amount: 100000, payrollId: "p1" })] }, OCT, undefined, "takeHome"), null);
});

test("収入の行き先：取り置きの残高の増え（入れた−使った）を取り置きに数え、取り置きから払った分の二重数えを避ける", () => {
  const txs = [tx("i1", { type: "income", categoryId: "cPay", amount: 100000 }), tx("v1", { categoryId: "cHobby", amount: 4000, reserveId: "rs1" })];
  const moves = [
    { id: "m1", createdAt: T0, updatedAt: T0, deletedAt: null, reserveId: "rs1", kind: "assign", amount: 10000, date: "2026-10-05" },
    { id: "m2", createdAt: T0, updatedAt: T0, deletedAt: null, reserveId: "rs1", kind: "spend", amount: 4000, date: "2026-10-06", txId: "v1" },
  ] as ReserveMove[];
  const dest = incomeDestination({ transactions: txs, categories: cats, accounts: [], reserveMoves: moves }, OCT)!;
  assert.equal(dest.segments.find((s) => s.key === "savings")?.amount, 6000);
  assert.equal(dest.segments.find((s) => s.key === "savings")?.details.reduce((sum, item) => sum + item.amount, 0), 6000);
  assert.equal(dest.segments.find((s) => s.label === "趣味")?.amount, 4000);
  assert.equal(dest.segments.find((s) => s.key === "remaining")?.amount, 90000);
});

test("収入の行き先：同名の取り置きも別行とし、内訳の合計は親行と一致する", () => {
  const data = sampleData();
  data.transactions = [tx("income", { type: "income", categoryId: "cPay", amount: 100000 })];
  data.categories = cats;
  data.reserves = [
    { ...data.reserves[0], id: "rs1", name: "旅行" },
    { ...data.reserves[0], id: "rs2", name: "旅行" },
  ];
  data.reserveMoves = [
    { ...data.reserveMoves[0], id: "m1", reserveId: "rs1", amount: 3000 },
    { ...data.reserveMoves[0], id: "m2", reserveId: "rs2", amount: 5000 },
  ];
  const savings = incomeDestination(data, OCT)!.segments.find((segment) => segment.key === "savings")!;
  assert.deepEqual(savings.details.map((row) => [row.id, row.label, row.amount]), [["rs2", "旅行", 5000], ["rs1", "旅行", 3000]]);
  assert.equal(savings.details.reduce((sum, row) => sum + row.amount, 0), savings.amount);
});

test("古いバックアップ（tagMode あり・タグ daily/satisfied/regret・種類と目安なし）が読めて、書き出しても同じ", () => {
  const d = sampleData();
  d.transactions = [tx("t1", { tag: "daily" }), tx("t2", { tag: "satisfied" }), tx("t3", { tag: "regret" })];
  d.categories = [category("c0"), category("c1", { parentId: "c0", tagMode: "defaultDaily" }), category("c2", { parentId: "c0", tagMode: "mustChoose" })];
  const text = JSON.stringify(buildBackup(d, defaultSettings(), "2026-12-01T00:00:00.000Z"));
  const parsed = parseBackup(text);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.backup.transactions.map((t) => t.tag), ["daily", "satisfied", "regret"]); // 保存値は書き換えない
  assert.deepEqual(parsed.backup.categories.map((c) => c.tagMode), ["none", "defaultDaily", "mustChoose"]);
  assert.equal(JSON.stringify(buildBackup(parsed.backup, parsed.backup.settings, "2026-12-01T00:00:00.000Z")), text);
  // 種類は古いデータでも決まる
  assert.deepEqual(parsed.backup.categories.map((c) => costTypeOf(c)), ["fixed", "variable", "variable"]);
});

test("新しい項目（種類・目安）は省略できる。入っていれば形を確かめる", () => {
  const ok = JSON.parse(JSON.stringify(buildBackup(sampleData(), defaultSettings(), "2026-12-01T00:00:00.000Z"))) as Any;
  ok.categories[1].costType = "fixed";
  ok.categories[1].monthlyTarget = 30000;
  assert.equal(validateBackup(ok).ok, true);
  ok.categories[1].costType = "other";
  assert.equal(validateBackup(ok).ok, false);
  ok.categories[1].costType = "variable";
  ok.categories[1].monthlyTarget = 0;
  assert.equal(validateBackup(ok).ok, false);
  ok.categories[1].monthlyTarget = 1.5;
  assert.equal(validateBackup(ok).ok, false);
});

test("集計の2段（v2.0.0）：上はお金の種類（支出の合計＝100%）、下はタグ（変動費の合計＝100%）。変動費は満足・見直し・タグなしの合計", async () => {
  const { twoTierBreakdown, inSpendGroup } = await import("../src/summaryLogic.js");
  const tier = twoTierBreakdown({ daily: 2000, satisfied: 3000, regret: 1000, fixed: 3000, deduction: 1000 });
  assert.equal(tier.total, 10000);
  assert.equal(tier.variable, 6000);
  assert.deepEqual(tier.kinds.map((r) => [r.key, r.amount, r.ratio]), [["variable", 6000, 0.6], ["fixed", 3000, 0.3], ["deduction", 1000, 0.1]]);
  assert.deepEqual(tier.tags.map((r) => [r.key, r.amount, r.ratio]), [["satisfied", 3000, 0.5], ["regret", 1000, 1 / 6], ["daily", 2000, 1 / 3]]);
  const empty = twoTierBreakdown({ daily: 0, satisfied: 0, regret: 0, fixed: 0, deduction: 0 });
  assert.ok(empty.kinds.every((r) => r.ratio === 0) && empty.tags.every((r) => r.ratio === 0));
  const fixedIds = new Set(["cRent"]);
  assert.equal(inSpendGroup(tx("a", { categoryId: "cMeal", tag: "satisfied" }), fixedIds, "variable"), true);
  assert.equal(inSpendGroup(tx("b", { categoryId: "cMeal" }), fixedIds, "variable"), true);
  assert.equal(inSpendGroup(tx("c", { categoryId: "cRent" }), fixedIds, "variable"), false);
  assert.equal(inSpendGroup(tx("d", { categoryId: "cTax", payrollId: "p1" }), fixedIds, "deduction"), true);
});
