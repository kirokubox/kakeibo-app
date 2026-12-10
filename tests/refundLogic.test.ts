import assert from "node:assert/strict";
import test from "node:test";
import { countedExpense, countedIncome, summarize } from "../src/periodLogic.js";
import { REFUND_CATEGORY_ID, refundCandidates, refundOvers, refundableOf, syncRefunds } from "../src/refundLogic.js";
import { T0, tx } from "./fixtures.js";

const NOW = "2026-12-08T00:00:00.000Z";
const refund = (id: string, target: string, amount: number, date = "2026-10-20") =>
  tx(id, { type: "income", categoryId: REFUND_CATEGORY_ID, amount, date, refunds: { txId: target } });

test("返品・キャンセルの返金：元の支出から引き、返金は収入に数えない（v3.9.0）", () => {
  const buy = tx("buy", { amount: 8000, date: "2026-10-01", refunded: 3000 });
  assert.equal(countedExpense(buy), 5000);
  assert.equal(countedIncome(refund("r", "buy", 3000)), 0);
  // 立替と一緒：支出 − 立替 − 返金（0未満にならない）
  const both = tx("both", { amount: 8000, reimbursement: { counterparty: "テスト友人", amount: 4000 }, refunded: 9000 });
  assert.equal(countedExpense(both), 0);
  // 結んでいない返金の分類の収入は、ふつうの収入
  assert.equal(countedIncome(tx("plain", { type: "income", categoryId: REFUND_CATEGORY_ID, amount: 700 })), 700);
  // 期間の合計：買った日の期間の支出が減り、返ってきた日の期間の収入は増えない
  const s = summarize([buy, refund("r", "buy", 3000)], { start: "2026-10-01", end: "2026-10-31" });
  assert.equal(s.expense, 5000);
  assert.equal(s.income, 0);
});

test("返金の結びをそろえる：支出の返ってきた額、消えた支出への結びを外す", () => {
  const txs = [
    tx("buy", { amount: 8000 }),
    refund("r1", "buy", 3000),
    refund("r2", "buy", 1000),
    tx("old", { amount: 500, refunded: 500 }), // もう返金が無い
    refund("gone", "deleted", 200),
    tx("deleted", { amount: 900, deletedAt: T0 }),
    tx("cat", { type: "income", categoryId: "c-other", amount: 100, refunds: { txId: "buy" } }), // 返金の分類でない
  ];
  const out = syncRefunds(txs, NOW);
  const byId = new Map(out.map((t) => [t.id, t]));
  assert.equal(byId.get("buy")?.refunded, 4000);
  assert.equal(byId.get("old")?.refunded, undefined);
  assert.ok(byId.has("old"));
  assert.equal(byId.get("gone")?.refunds, undefined);
  assert.equal(byId.get("cat")?.refunds, undefined);
  // 分類でない結びの収入は、支出の返ってきた額に入れない
  assert.equal(syncRefunds(txs.map((t) => byId.get(t.id) ?? t), NOW).length, 0);
});

test("返金した支出の候補と、まだ返せる額", () => {
  const txs = [
    tx("a", { amount: 5000, date: "2026-10-10" }),
    tx("b", { amount: 2000, date: "2026-10-15" }),
    tx("later", { amount: 1000, date: "2026-10-25" }),
    tx("old", { amount: 1000, date: "2026-01-01" }),
    refund("r", "b", 2000),
    refund("ra", "a", 1500),
  ];
  // 日数で切らない（v4.0.0）：古い支出も出る。返金の日より後の支出は出ない
  assert.deepEqual(refundCandidates(txs, "2026-10-20").map((c) => [c.tx.id, c.refundable]), [["a", 3500], ["old", 1000]]);
  // 編集中の返金は数えない
  assert.deepEqual(refundCandidates(txs, "2026-10-20", "r").map((c) => [c.tx.id, c.refundable]), [["b", 2000], ["a", 3500], ["old", 1000]]);
  assert.equal(refundableOf(txs[0], txs, "ra"), 5000);
});

test("支出を超えた返金：超えた分だけふつうの収入に数える（v4.0.0）", () => {
  const txs = [
    tx("buy", { amount: 3000, date: "2026-10-01" }),
    refund("r1", "buy", 2000, "2026-10-05"),
    refund("r2", "buy", 1500, "2026-10-06"), // 残り1000に充て、500が超えた分
    tx("half", { amount: 4000, reimbursement: { counterparty: "テスト友人", amount: 3000 } }),
    refund("r3", "half", 1200), // 自分の分1000を超えた200
  ];
  const overs = refundOvers(txs);
  assert.equal(overs.get("r1"), undefined);
  assert.equal(overs.get("r2"), 500);
  assert.equal(overs.get("r3"), 200);
  const out = syncRefunds(txs, NOW);
  const byId = new Map(out.map((t) => [t.id, t]));
  assert.equal(byId.get("r2")?.refundOver, 500);
  assert.equal(countedIncome(byId.get("r2")!), 500);
  assert.equal(countedExpense(byId.get("buy")!), 0);
  // そろえたあとは変わらない
  const synced = txs.map((t) => byId.get(t.id) ?? t);
  assert.equal(syncRefunds(synced, NOW).length, 0);
  // 返金を直して超えなくなったら、超えた分を消す
  const fixed = synced.map((t) => (t.id === "r2" ? { ...t, amount: 1000 } : t));
  const again = new Map(syncRefunds(fixed, NOW).map((t) => [t.id, t]));
  assert.equal(again.has("r2"), true);
  assert.equal(again.get("r2")?.refundOver, undefined);
});
