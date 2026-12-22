// v1.4.0：予定出費と取り置きのつながり・使い切った取り置き・使う月を過ぎた取り置き・立替の「返ってきた」・予定出費の一覧・サブスクの一覧
import assert from "node:assert/strict";
import test from "node:test";
import { planSetAside, visiblePlanned } from "../src/plannedLogic.js";
import { SETTLE_CATEGORY_ID, returnEntryPrefill } from "../src/reimburseLogic.js";
import { newMove, overdueReserves, postponeReserve, shouldAutoClose } from "../src/reserveLogic.js";
import { SUBSCRIPTION_CATEGORY_ID, activeSubscriptions, latestDecisions, monthlyTotal, summarizeSubscriptions } from "../src/subscriptionLogic.js";
import type { Base, PlannedExpense, Recurring, Reserve, SubscriptionReview, Transaction } from "../src/types.js";
import { T0, tx } from "./fixtures.js";

const base = (id: string): Base => ({ id, createdAt: T0, updatedAt: T0, deletedAt: null });
const reserve = (id: string, extra: Partial<Reserve> = {}): Reserve => ({ ...base(id), name: `取り置き${id}`, ...extra });
const planned = (id: string, extra: Partial<PlannedExpense> = {}): PlannedExpense => ({ ...base(id), name: "架空のセミナー代", month: "2026-12", amount: 20000, ...extra });

test("予定出費から目的別のお金もまとめて作る：同じ名前・金額・月の貯金を作って結ぶ（自動では閉じない。v4.9.0）", () => {
  const plan = planSetAside(planned("p1"), [], base("r-new"));
  assert.equal(plan.kind, "create");
  if (plan.kind !== "create") return;
  assert.equal(plan.reserve.name, "架空のセミナー代");
  assert.equal(plan.reserve.targetAmount, 20000);
  assert.equal(plan.reserve.targetMonth, "2026-12");
  assert.equal(plan.reserve.purpose, "save");
  assert.equal(plan.reserve.repeat, true);
  assert.equal(plan.planned.reserveId, "r-new");
});

test("使い切った1回きりの取り置きは自動で閉じる。残りがある・くり返し使う・閉じているものは閉じない", () => {
  assert.equal(shouldAutoClose(reserve("a"), 0), true);
  assert.equal(shouldAutoClose(reserve("a"), 500), false);
  assert.equal(shouldAutoClose(reserve("a", { repeat: true }), 0), false);
  assert.equal(shouldAutoClose(reserve("a", { closedAt: T0 }), 0), false);
});

test("使う月を過ぎて残高がある1回きりの取り置きだけ、お知らせに出す。延ばすと来月になる", () => {
  const rs = [
    reserve("past", { targetMonth: "2026-11" }),
    reserve("empty", { targetMonth: "2026-10" }),
    reserve("now", { targetMonth: "2026-12" }),
    reserve("repeat", { targetMonth: "2026-09", repeat: true }),
    reserve("closed", { targetMonth: "2026-09", closedAt: T0 }),
    reserve("nomonth"),
  ];
  const moves = rs.filter((r) => r.id !== "empty").map((r, i) => newMove(base(`m${i}`), r.id, "assign", 1000, "2026-10-01"));
  const list = overdueReserves(rs, moves, "2026-12-02");
  assert.deepEqual(list.map((o) => [o.reserve.id, o.balance]), [["past", 1000]]);
  assert.equal(postponeReserve(rs[0], "2026-12-02").targetMonth, "2027-01");
});

test("未回収の立替の「返ってきた」：立替返金・相手・残りの額・その立替を入れる", () => {
  const spent = tx("t1", { amount: 3000, content: "架空の店", reimbursement: { counterparty: "相手A", amount: 1500 } });
  assert.deepEqual(returnEntryPrefill({ tx: spent, remaining: 1200 }), { content: "相手A", amount: 1200, categoryId: SETTLE_CATEGORY_ID, settlesTxId: "t1" });
});

test("予定出費の一覧：済みのものは、その月が終わったら出さない。済みでないものは過ぎても出す", () => {
  const list = [
    planned("done-past", { month: "2026-11", doneAt: T0 }),
    planned("done-now", { month: "2026-12", doneAt: T0 }),
    planned("open-past", { month: "2026-11" }),
  ];
  assert.deepEqual(visiblePlanned(list, "2026-12-02").map((p) => p.id), ["done-now", "open-past"]);
});

function sub(id: string, content: string, date: string, extra: Partial<Transaction> = {}): Transaction {
  return tx(id, { categoryId: SUBSCRIPTION_CATEGORY_ID, content, date, amount: 990, ...extra });
}
const subRec = (id: string, content: string, extra: Partial<Recurring> = {}): Recurring => ({
  ...base(id),
  template: { type: "expense", amount: 1200, accountId: "a1", categoryId: SUBSCRIPTION_CATEGORY_ID, content, memo: "" },
  rule: { every: "month", day: 10 },
  startDate: "2026-12-10",
  holidayShift: "none",
  estimated: false,
  ...extra,
});

test("サブスク：繰り返しから作った明細は繰り返しの単位でまとめる。内容の文字が変わっても1行", () => {
  const list = [
    sub("a", "テスト配信", "2026-10-05", { recurringId: "r1" }),
    sub("b", "テスト配信プラン", "2026-11-05", { recurringId: "r1" }),
    sub("c", "テスト配信", "2026-11-20"),
  ];
  const s = summarizeSubscriptions(list);
  assert.equal(s.length, 2);
  const fromRec = s.find((x) => x.recurringId === "r1")!;
  assert.equal(fromRec.count, 2);
  assert.equal(fromRec.content, "テスト配信プラン");
});

test("サブスク：明細がまだ無いサブスクの繰り返しも見直しの対象。終わった繰り返しは入れない", () => {
  const s = summarizeSubscriptions([], [subRec("r2", "テスト音楽"), subRec("r3", "終わった", { endDate: "2026-11-30" })], "2026-12-02");
  assert.deepEqual(s.map((x) => [x.content, x.count, x.nextDate]), [["テスト音楽", 0, "2026-12-10"]]);
  assert.equal(monthlyTotal(s, new Map(), "2026-12-02"), 1200);
});

test("サブスクの一覧は今払っているものだけ：やめたもの・最後の支払いから3か月以上は出さない（やめたのに続いているものは出す）", () => {
  const list = [
    sub("keep", "続けているもの", "2026-11-25"),
    sub("old", "止まったもの", "2026-08-30"),
    sub("cancel", "やめたもの", "2026-11-01"),
    sub("still", "やめたのに続く", "2026-11-28"),
  ];
  const reviews: SubscriptionReview[] = [{ ...base("rv"), reviewedAt: "2026-11-10", items: [{ content: "やめたもの", decision: "cancel", amount: 990 }, { content: "やめたのに続く", decision: "cancel", amount: 990 }] }];
  const s = summarizeSubscriptions(list);
  const shown = activeSubscriptions(s, latestDecisions(reviews), new Set(["やめたのに続く"].map((c) => s.find((x) => x.content === c)!.key)), "2026-12-02");
  assert.deepEqual(shown.map((x) => x.content).sort(), ["やめたのに続く", "続けているもの"].sort());
});
