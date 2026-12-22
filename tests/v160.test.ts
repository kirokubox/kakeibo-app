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
import { moneyKindBreakdown, moneyKindOf, tagSpendBreakdown } from "../src/summaryLogic.js";
import { buildInitialTags } from "../src/tagLogic.js";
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

test("集計のお金の種類：固定費と控除は分類・給料明細で決める（タグでは決めない）。タグは固定費にも数える（v3.0.0）", () => {
  const txs = [
    tx("a", { categoryId: "cMeal", amount: 100 }),
    tx("b", { categoryId: "cMeal", amount: 200, tag: "daily" }),
    tx("c", { categoryId: "cMeal", amount: 400, tag: "satisfied" }),
    tx("d", { categoryId: "cMeal", amount: 800, tag: "regret" }),
    tx("e", { categoryId: "cRent", amount: 1600, tag: "regret" }),
    tx("f", { categoryId: "cTax", amount: 3200, payrollId: "p1" }),
  ];
  assert.equal(moneyKindOf(txs[4], fixed), "fixed");
  assert.equal(moneyKindOf(txs[5], fixed), "deduction");
  assert.deepEqual(moneyKindBreakdown(txs, OCT, fixed).rows.map((r) => [r.key, r.amount]), [["variable", 1500], ["fixed", 1600], ["deduction", 3200]]);
  const b = tagSpendBreakdown(txs, OCT, fixed, buildInitialTags(T0));
  assert.deepEqual(b.rows.map((r) => [r.name, r.amount]), [["見直し", 2400], ["満足", 400], ["タグなし", 300]]); // 見直し＝変動費800＋固定費1,600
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

test("収入の行き先：額面＝100%。控除｜固定費｜変動費（目安の分類ごと）｜その他の変動費｜目的別・ほかの資産｜残り。手取りの位置", () => {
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
    [["deduction", "控除", 10000], ["fixed", "固定費", 30000], ["variable", "食費", 12000], ["variable", "趣味", 5000], ["other", "その他の変動費", 3000], ["savings", "目的別・ほかの資産", 10000], ["remaining", "残り", 30000]],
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

test("集計の2段（v3.0.0）：上はお金の種類（支出の合計＝100%）、押した先の種類ごとのタグ（その種類の合計＝100%）", async () => {
  const { inFocus } = await import("../src/summaryLogic.js");
  const fixedIds = new Set(["cRent"]);
  const txs = [
    tx("a", { categoryId: "cMeal", amount: 2000 }),
    tx("b", { categoryId: "cMeal", amount: 3000, tag: "satisfied" }),
    tx("c", { categoryId: "cRent", amount: 3000, tag: "satisfied" }),
    tx("d", { categoryId: "cTax", amount: 1000, payrollId: "p1" }),
  ];
  const k = moneyKindBreakdown(txs, OCT, fixedIds);
  assert.deepEqual(k.rows.map((r) => [r.key, r.amount, r.ratio]), [["variable", 5000, 5 / 9], ["fixed", 3000, 3 / 9], ["deduction", 1000, 1 / 9]]);
  const tags = buildInitialTags(T0);
  const inVar = tagSpendBreakdown(txs, OCT, fixedIds, tags, "variable");
  assert.equal(inVar.base, 5000);
  assert.deepEqual(inVar.rows.map((r) => [r.name, r.ratio]), [["満足", 0.6], ["タグなし", 0.4], ["見直し", 0]]);
  const inFix = tagSpendBreakdown(txs, OCT, fixedIds, tags, "fixed");
  assert.deepEqual(inFix.rows.filter((r) => r.amount > 0).map((r) => [r.name, r.ratio]), [["満足", 1]]);
  const active = new Set(tags.map((d) => d.id));
  assert.equal(inFocus(txs[1], fixedIds, { kind: "money", key: "variable" }, active), true);
  assert.equal(inFocus(txs[2], fixedIds, { kind: "money", key: "variable" }, active), false);
  assert.equal(inFocus(txs[2], fixedIds, { kind: "tag", id: "tag:satisfied" }, active), true); // 固定費のタグも
  assert.equal(inFocus(txs[3], fixedIds, { kind: "tag", id: null }, active), false); // 控除はタグなしにも入れない
  assert.equal(inFocus(txs[0], fixedIds, { kind: "tag", id: null }, active), true);
});
