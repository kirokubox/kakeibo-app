import assert from "node:assert/strict";
import test from "node:test";
import { computeBalances } from "../src/accountLogic.js";
import { categoryTargetRows } from "../src/budgetLogic.js";
import { upcomingCardDebits } from "../src/cardDebitLogic.js";
import { childTargetSummary } from "../src/categoryLogic.js";
import { incomeDestination } from "../src/destinationLogic.js";
import { mergeAccount, mergeCategory } from "../src/mergeLogic.js";
import { account, category, emptyData, sampleData, T0, tx } from "./fixtures.js";

test("非表示カードは未払い0円なら予定に出さず、未払いがあれば出す", () => {
  const card = account("card", { group: "card", hidden: true, openingBalance: 0, card: { paymentDay: 27, holidayShift: "none", paymentAccountId: "bank" } });
  const data = { accounts: [account("bank", { group: "bank" }), card], transactions: [] as ReturnType<typeof tx>[], cardStatements: [] };
  assert.equal(upcomingCardDebits(data, "2026-10-15").length, 0);
  data.transactions.push(tx("unpaid", { accountId: "card", amount: 1000 }));
  assert.equal(upcomingCardDebits(data, "2026-10-15").length, 1);
});

test("資産をまとめる：全参照と振替の両側、初期残高を移す", () => {
  const d = sampleData();
  d.accounts[0].group = "bank";
  d.accounts[1].group = "bank";
  d.accounts.push(account("card", { group: "card", card: { paymentDay: 27, holidayShift: "none", paymentAccountId: "a1" } }));
  d.transactions.push(tx("to", { type: "transfer", accountId: "a2", toAccountId: "a1" }));
  const before = computeBalances(d.accounts, d.transactions);
  const plan = mergeAccount(d, "a1", d.accounts[1], T0);
  assert.equal(plan.changes.transactions?.find((t) => t.id === "t2")?.accountId, "a2");
  assert.equal(plan.changes.transactions?.find((t) => t.id === "to")?.toAccountId, "a2");
  assert.equal(plan.changes.recurrings?.[0].template.accountId, "a2");
  assert.equal(plan.changes.favorites?.[0].template.accountId, "a2");
  assert.equal(plan.changes.payrolls?.[0].accountId, "a2");
  assert.equal(plan.changes.plannedIncomes?.[0].accountId, "a2");
  assert.equal(plan.changes.accounts?.find((a) => a.id === "card")?.card?.paymentAccountId, "a2");
  assert.equal(plan.changes.accounts?.find((a) => a.id === "a2")?.openingBalance, 2000);
  const txs = d.transactions.map((t) => plan.changes.transactions?.find((c) => c.id === t.id) ?? t);
  const accounts = d.accounts.map((a) => plan.changes.accounts?.find((c) => c.id === a.id) ?? a);
  const after = computeBalances(accounts, txs);
  assert.equal(after.get("a2"), (before.get("a1") ?? 0) + (before.get("a2") ?? 0));
  assert.throws(() => mergeAccount(d, "a1", account("wrong", { group: "card" }), T0));
});

test("小分類をまとめる：明細・ひな形・給料明細を移し、種類違いを止める", () => {
  const d = sampleData();
  d.categories.push(category("c2", { parentId: "c0" }));
  const plan = mergeCategory(d, "c1", "c2", T0);
  assert.equal(plan.changes.transactions?.find((t) => t.id === "t1")?.categoryId, "c2");
  assert.equal(plan.changes.recurrings?.[0].template.categoryId, "c2");
  assert.equal(plan.changes.favorites?.[0].template.categoryId, "c2");
  assert.equal(plan.changes.payrolls?.[0].lines[0].kind !== "settlement" && plan.changes.payrolls?.[0].lines[0].categoryId, "c2");
  assert.equal(plan.changes.categories?.[0].deletedAt, T0);
  d.categories[2].kind = "income";
  assert.throws(() => mergeCategory(d, "c1", "c2", T0));
});

test("大分類の目安：全小分類の支出を数え、合計・警告とホームの三つの形", () => {
  const parent = category("p", { name: "食費", monthlyTarget: 10000 });
  const a = category("a", { parentId: "p", monthlyTarget: 7000 });
  const b = category("b", { parentId: "p", monthlyTarget: 5000 });
  const c = category("c", { parentId: "p" });
  const items = [parent, a, b, c];
  const txs = [tx("a1", { categoryId: "a", amount: 3000 }), tx("c1", { categoryId: "c", amount: 2000 })];
  const span = { start: "2026-10-01", end: "2026-10-31" };
  assert.deepEqual(categoryTargetRows(txs, items, span).map((r) => [r.name, r.spent, r.target, r.children?.length]), [["食費", 5000, 10000, 2]]);
  assert.deepEqual(childTargetSummary([a, b, c], 10000), { total: 12000, over: 2000, showSum: false });
  assert.deepEqual(childTargetSummary([a, b, c], null), { total: 12000, over: 0, showSum: true });
  const noParent = items.map((x) => x.id === "p" ? { ...x, monthlyTarget: undefined } : x);
  assert.equal(categoryTargetRows(txs, noParent, span)[0].summed, true);
  assert.equal(categoryTargetRows(txs, noParent, span)[0].spent, 5000);
  assert.equal(categoryTargetRows(txs, noParent.map((x) => x.id === "b" ? { ...x, monthlyTarget: undefined } : x), span)[0].name, a.name);
});

test("収入の行き先：大分類の目安があれば変動費を二重に数えない", () => {
  const d = emptyData();
  d.categories = [category("incomeP", { kind: "income" }), category("income", { kind: "income", parentId: "incomeP" }), category("p", { name: "食費", monthlyTarget: 10000 }), category("a", { parentId: "p", monthlyTarget: 3000, costType: "variable" }), category("b", { parentId: "p", costType: "variable" })];
  d.transactions = [tx("income", { type: "income", categoryId: "income", amount: 20000 }), tx("a", { categoryId: "a", amount: 2000 }), tx("b", { categoryId: "b", amount: 4000 })];
  const result = incomeDestination(d, { start: "2026-10-01", end: "2026-10-31" })!;
  assert.equal(result.segments.find((s) => s.label === "食費")?.amount, 6000);
  assert.equal(result.segments.filter((s) => s.key === "variable").length, 1);
});
