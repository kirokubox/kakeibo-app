import assert from "node:assert/strict";
import test from "node:test";
import { buildBackup, validateBackup } from "../src/backup.js";
import { summarizeHome } from "../src/budgetLogic.js";
import type { BudgetData, BudgetSettings } from "../src/budgetLogic.js";
import { defaultSettings } from "../src/constants.js";
import { indexExisting, planImport } from "../src/importPreview.js";
import { balanceOf, moveTitle, planSpendSync, planTransfer, reserveBalances, shouldOfferCloseAfterTransfer, splitReserves, totalReserveBalance, transferShortfalls, validateTransfer } from "../src/reserveLogic.js";
import type { BudgetSnapshot, Reserve, ReserveMove } from "../src/types.js";
import { YUTORI_ID, newYutori, planYutori, yutoriFirst, yutoriNotices, yutoriWeekMoveId } from "../src/yutoriLogic.js";
import type { YutoriContext } from "../src/yutoriLogic.js";
import { T0, T1, account, category, emptyData, sampleData, tx, viaJson } from "./fixtures.js";

// 架空の金額だけを使う。自分で決める予算：1日1000円（週7000円）。週は月曜始まり
const MANUAL: BudgetSettings = {
  payday: 25, paydayHolidayShift: "before", defenseFund: 0, budgetMonthBoundary: "calendar",
  budgetMode: "manual", budgetPlans: [{ from: "2026-01-01", rule: { kind: "perDay", amount: 1000 } }],
};
const AUTO: BudgetSettings = { payday: 25, paydayHolidayShift: "before", defenseFund: 0, budgetMonthBoundary: "calendar" };
const TODAY = "2026-11-18"; // 水。今週は 11-16〜11-22
const NOW = "2026-11-18T09:00:00.000Z";

let seq = 0;
const makeBase = () => ({ id: `n${++seq}`, createdAt: T0, updatedAt: T0, deletedAt: null });
const daily = (id: string, date: string, amount: number) => tx(id, { date, amount, tag: "daily" });

function yutori(extra: Partial<NonNullable<Reserve["yutori"]>> = {}, over: Partial<Reserve> = {}): Reserve {
  return { ...newYutori(makeBase(), MANUAL, "2026-11-02"), yutori: { autoWeekSurplus: true, subtractOverspend: false, since: "2026-11-02", ...extra }, ...over };
}

function ctx(over: Partial<YutoriContext> = {}): YutoriContext {
  return { reserves: [yutori()], reserveMoves: [], transactions: [daily("t0", "2026-11-03", 1)], categories: [], snapshots: [], settings: MANUAL, today: TODAY, makeBase, now: NOW, ...over };
}

/** 書き込みを今ある記録に反映する（開くたびの同期を再現） */
function apply(moves: ReserveMove[], written: ReserveMove[]): ReserveMove[] {
  const map = new Map(moves.map((m) => [m.id, m]));
  for (const m of written) map.set(m.id, m);
  return [...map.values()];
}

test("ゆとりの作成：固定id・名前・くり返し使う。自分で決める予算なら自動オン、自動ならオフ。超えた週は引かない", () => {
  const manual = newYutori(makeBase(), MANUAL, TODAY);
  assert.equal(manual.id, YUTORI_ID);
  assert.equal(manual.name, "ゆとり");
  assert.equal(manual.repeat, true);
  assert.equal(manual.targetAmount, undefined);
  assert.deepEqual(manual.yutori, { autoWeekSurplus: true, subtractOverspend: false, since: TODAY });
  assert.equal(newYutori(makeBase(), AUTO, TODAY).yutori?.autoWeekSurplus, false);
});

test("ゆとりが無ければ作る（明細が1件もないうちは作らない・2回目は作らない）", () => {
  const none = planYutori(ctx({ reserves: [], transactions: [] }));
  assert.equal(none.reserves.length, 0);
  const made = planYutori(ctx({ reserves: [] }));
  assert.equal(made.reserves.length, 1);
  assert.equal(made.reserves[0].id, YUTORI_ID);
  assert.equal(made.reserves[0].yutori?.since, TODAY);
  const again = planYutori(ctx({ reserves: made.reserves }));
  assert.equal(again.reserves.length, 0);
});

test("週の余り：予算−使った額を、週の最終日の翌日の日付で入れる。id と weekStart は固定", () => {
  const plan = planYutori(ctx({ transactions: [daily("t1", "2026-11-03", 2000), daily("t2", "2026-11-10", 6000)] }));
  const byId = new Map(plan.reserveMoves.map((m) => [m.id, m]));
  const w1 = byId.get(yutoriWeekMoveId("2026-11-02"));
  assert.ok(w1);
  assert.equal(w1.kind, "assign");
  assert.equal(w1.amount, 5000);
  assert.equal(w1.date, "2026-11-09");
  assert.equal(w1.reserveId, YUTORI_ID);
  assert.equal(w1.weekStart, "2026-11-02");
  assert.equal(byId.get("yutori-week-2026-11-09")?.amount, 1000);
  assert.equal(byId.get("yutori-week-2026-11-09")?.date, "2026-11-16");
  assert.equal(plan.reserveMoves.length, 2); // 今週（11-16〜）は作らない
});

test("今週と、since より前に始まる週は作らない", () => {
  const early = planYutori(ctx({ reserves: [yutori({ since: "2026-11-03" })] })); // 11-02 の週は since より前に始まる
  assert.deepEqual(early.reserveMoves.map((m) => m.id), ["yutori-week-2026-11-09"]);
  const sameDay = planYutori(ctx({ today: "2026-11-09" })); // 11-09 の週はまだ終わっていない
  assert.deepEqual(sameDay.reserveMoves.map((m) => m.id), ["yutori-week-2026-11-02"]);
});

test("予算を超えた週：引かない設定なら出し入れなし、引く設定なら超えた分を release", () => {
  const txs = [daily("t1", "2026-11-03", 9000)]; // 週7000円 → 2000円超え
  const off = planYutori(ctx({ transactions: txs }));
  assert.equal(off.reserveMoves.some((m) => m.weekStart === "2026-11-02"), false);
  const on = planYutori(ctx({ reserves: [yutori({ subtractOverspend: true })], transactions: txs }));
  const m = on.reserveMoves.find((x) => x.weekStart === "2026-11-02");
  assert.equal(m?.kind, "release");
  assert.equal(m?.amount, 2000);
});

test("subtractOverspend を切り替えると、次の同期で出し入れが直る（引く→引かない で論理削除）", () => {
  const txs = [daily("t1", "2026-11-03", 9000)];
  let moves = apply([], planYutori(ctx({ reserves: [yutori({ subtractOverspend: true })], transactions: txs })).reserveMoves);
  const rel = moves.find((x) => x.weekStart === "2026-11-02");
  assert.equal(rel?.deletedAt, null);
  const next = planYutori(ctx({ reserveMoves: moves, transactions: txs }));
  const gone = next.reserveMoves.find((x) => x.id === rel?.id);
  assert.equal(gone?.deletedAt, NOW);
});

test("後から明細を足すと、同じidの出し入れが直る。同じなら何も書かない", () => {
  const first = planYutori(ctx({ transactions: [daily("t1", "2026-11-03", 2000)] }));
  let moves = apply([], first.reserveMoves);
  const w = moves.find((m) => m.weekStart === "2026-11-02");
  assert.equal(w?.amount, 5000);
  // 同じ状態でもう一度：書き込みなし
  assert.equal(planYutori(ctx({ reserveMoves: moves, transactions: [daily("t1", "2026-11-03", 2000)] })).reserveMoves.filter((m) => m.weekStart === "2026-11-02").length, 0);
  // 週明けに前の週の明細を後から入れた
  const later = [daily("t1", "2026-11-03", 2000), daily("t9", "2026-11-05", 3000)];
  const fixed = planYutori(ctx({ reserveMoves: moves, transactions: later }));
  const upd = fixed.reserveMoves.find((m) => m.weekStart === "2026-11-02");
  assert.equal(upd?.id, w?.id);
  assert.equal(upd?.amount, 2000);
  moves = apply(moves, fixed.reserveMoves);
  assert.equal(reserveBalances(moves).get(YUTORI_ID), 2000 + 7000); // 11-09 の週は明細なし＝予算ぶん丸ごと余り
});

test("余りが無くなったら論理削除（予算ちょうど）、論理削除したあと余りが戻れば復活する", () => {
  let moves = apply([], planYutori(ctx({ transactions: [daily("t1", "2026-11-03", 2000)] })).reserveMoves);
  const exact = [daily("t1", "2026-11-03", 7000)];
  const del = planYutori(ctx({ reserveMoves: moves, transactions: exact }));
  const gone = del.reserveMoves.find((m) => m.weekStart === "2026-11-02");
  assert.equal(gone?.deletedAt, NOW);
  moves = apply(moves, del.reserveMoves);
  assert.equal(balanceOf(YUTORI_ID, moves), 7000); // 11-09 の週ぶんだけ残る
  const back = planYutori(ctx({ reserveMoves: moves, transactions: [daily("t1", "2026-11-03", 1000)] }));
  const revived = back.reserveMoves.find((m) => m.weekStart === "2026-11-02");
  assert.equal(revived?.deletedAt, null);
  assert.equal(revived?.amount, 6000);
});

test("週の余りを自動で入れる がオフなら、何も作らず、作り済みも変えない", () => {
  const moves = apply([], planYutori(ctx()).reserveMoves);
  const off = yutori({ autoWeekSurplus: false });
  assert.equal(planYutori(ctx({ reserves: [off] })).reserveMoves.length, 0);
  const changed = planYutori(ctx({ reserves: [off], reserveMoves: moves, transactions: [daily("t1", "2026-11-03", 9000)] }));
  assert.equal(changed.reserveMoves.length, 0);
});

test("ゆとりから払った支出は週の使った額に入らない（余りを減らさない）", () => {
  const spend = tx("t1", { date: "2026-11-03", amount: 2000, tag: "daily", reserveId: YUTORI_ID });
  const spendMove: ReserveMove = { ...makeBase(), id: "sp1", reserveId: YUTORI_ID, date: "2026-11-03", amount: 2000, kind: "spend", txId: "t1" };
  const plan = planYutori(ctx({ transactions: [spend], reserveMoves: [spendMove] }));
  assert.equal(plan.reserveMoves.find((m) => m.weekStart === "2026-11-02")?.amount, 7000);
});

test("自動の予算：その週の記録の金額で数える。記録の無い週はとばす", () => {
  const snap = (id: string, start: string, end: string, amount: number): BudgetSnapshot => ({ ...makeBase(), id, period: "week", start, end, amount, basis: {} });
  const plan = planYutori(ctx({
    settings: AUTO,
    snapshots: [snap("s1", "2026-11-02", "2026-11-08", 5000)], // 11-09 の週は記録なし
    transactions: [daily("t1", "2026-11-03", 1500)],
  }));
  assert.equal(plan.reserveMoves.length, 1);
  assert.equal(plan.reserveMoves[0].amount, 3500);
  assert.equal(plan.reserveMoves[0].weekStart, "2026-11-02");
});

test("お知らせ：ゆとりがマイナス→使える額から埋める。使える額マイナス→ゆとりから戻す", () => {
  const move = (kind: ReserveMove["kind"], amount: number): ReserveMove => ({ ...makeBase(), id: `m${++seq}`, reserveId: YUTORI_ID, date: "2026-11-09", amount, kind });
  const r = yutori();
  assert.deepEqual(yutoriNotices([r], [move("assign", 1000), move("release", 1800)], 5000), [{ kind: "fill", amount: 800 }]);
  assert.deepEqual(yutoriNotices([r], [move("assign", 3000)], -1200), [{ kind: "return", amount: 1200 }]);
  assert.deepEqual(yutoriNotices([r], [move("assign", 500)], -1200), [{ kind: "return", amount: 500 }]); // 残高まで
  assert.deepEqual(yutoriNotices([r], [move("assign", 3000)], 100), []);
  assert.deepEqual(yutoriNotices([r], [], -1200), []); // ゆとりが空なら戻すものがない
  assert.deepEqual(yutoriNotices([yutori({ subtractOverspend: true })], [move("assign", 3000)], -1200), []); // 引く設定なら出さない
});

test("ホームの「今月」：ゆとりから使った額（区切りの中だけ・ほかの取り置きは含めない）", () => {
  const d = emptyData();
  d.accounts = [account("a1", { group: "bank", openingBalance: 500000 })];
  d.categories = [category("c1", { tagMode: "defaultDaily" })];
  d.transactions = [tx("t1", { date: "2026-11-03", amount: 1200, tag: "daily", reserveId: YUTORI_ID }), tx("t2", { date: "2026-10-30", amount: 900, tag: "daily", reserveId: YUTORI_ID })];
  d.reserves = [yutori(), { ...makeBase(), id: "other", name: "テスト旅行" }];
  const mv = (id: string, reserveId: string, date: string, amount: number, kind: ReserveMove["kind"], txId?: string): ReserveMove => ({ ...makeBase(), id, reserveId, date, amount, kind, ...(txId ? { txId } : {}) });
  d.reserveMoves = [mv("a", YUTORI_ID, "2026-10-01", 5000, "assign"), mv("s1", YUTORI_ID, "2026-11-03", 1200, "spend", "t1"), mv("s2", YUTORI_ID, "2026-10-30", 900, "spend", "t2"), mv("s3", "other", "2026-11-04", 300, "spend")];
  const data: BudgetData = { accounts: d.accounts, categories: d.categories, transactions: d.transactions, recurrings: [], reserves: d.reserves, reserveMoves: d.reserveMoves, plannedExpenses: [] };
  const home = summarizeHome(data, [], MANUAL, TODAY);
  assert.equal(home.month.yutoriSpent, 1200);
  assert.equal(home.month.spent, 0); // ゆとりから払った分は使った額に入らない
  assert.equal(summarizeHome({ ...data, reserveMoves: [] }, [], MANUAL, TODAY).month.yutoriSpent, 0);
});

test("一覧：ゆとりが一番上", () => {
  const a: Reserve = { ...makeBase(), id: "a", name: "テストA", targetMonth: "2026-12" };
  const b: Reserve = { ...makeBase(), id: "b", name: "テストB" };
  assert.deepEqual(splitReserves([a, b, yutori()]).open.map((r) => r.id), [YUTORI_ID, "a", "b"]);
  assert.deepEqual(yutoriFirst([a, yutori()]).map((r) => r.id), [YUTORI_ID, "a"]);
});

test("履歴の見出し：週の余り（11/30〜12/6）・移した → 相手・移ってきた ← 相手", () => {
  const names = (id: string) => (id === "tr" ? "旅行" : "ゆとり");
  const base = { ...makeBase(), reserveId: YUTORI_ID, date: "2026-12-07", amount: 100 };
  assert.equal(moveTitle({ ...base, kind: "assign", weekStart: "2026-11-30" }, names), "週の余り（11/30〜12/6）");
  assert.equal(moveTitle({ ...base, kind: "release", transferId: "x", counterpartReserveId: "tr" }, names), "移した → 旅行");
  assert.equal(moveTitle({ ...base, kind: "assign", transferId: "x", counterpartReserveId: YUTORI_ID }, names), "移ってきた ← ゆとり");
  assert.equal(moveTitle({ ...base, kind: "spend" }, names), "使った");
});

// ---- 移す ----

const tripMoves: ReserveMove[] = [{ ...makeBase(), id: "g1", reserveId: "trip", date: "2026-11-01", amount: 10000, kind: "assign" }];

test("移す：release＋assign の2件。同じ transferId、相手の counterpartReserveId、日付は同じ", () => {
  const [out, into] = planTransfer({ fromId: "trip", toId: YUTORI_ID, amount: 4000, date: TODAY, transferId: "tf1", makeBase });
  assert.equal(out.kind, "release");
  assert.equal(out.reserveId, "trip");
  assert.equal(out.counterpartReserveId, YUTORI_ID);
  assert.equal(into.kind, "assign");
  assert.equal(into.reserveId, YUTORI_ID);
  assert.equal(into.counterpartReserveId, "trip");
  assert.equal(out.transferId, "tf1");
  assert.equal(into.transferId, "tf1");
  assert.notEqual(out.id, into.id);
  assert.equal(out.date, TODAY);
  assert.equal(into.date, TODAY);
  assert.equal(out.amount, 4000);
  assert.equal(into.amount, 4000);
});

test("移す：残高まで。合計残高は変わらない", () => {
  assert.equal(validateTransfer(10000, 10000), null);
  assert.equal(validateTransfer(10001, 10000), "移せるのは残高までです");
  assert.notEqual(validateTransfer(0, 10000), null);
  assert.notEqual(validateTransfer(null, 10000), null);
  const reserves: Reserve[] = [{ ...makeBase(), id: "trip", name: "テスト旅行" }, yutori()];
  const before = totalReserveBalance(reserves, tripMoves);
  const after = [...tripMoves, ...planTransfer({ fromId: "trip", toId: YUTORI_ID, amount: 10000, date: TODAY, transferId: "tf1", makeBase })];
  assert.equal(totalReserveBalance(reserves, after), before);
  assert.equal(balanceOf("trip", after), 0);
  assert.equal(balanceOf(YUTORI_ID, after), 10000);
});

test("移す：結んだ予定出費の取り置き済みが足りなくなるときに知らせる", () => {
  const planned = [{ ...makeBase(), id: "p1", name: "テスト帰省", month: "2026-12", amount: 8000, reserveId: "trip" }];
  assert.deepEqual(transferShortfalls("trip", 2000, tripMoves, planned), []); // 残り8000で足りる
  assert.deepEqual(transferShortfalls("trip", 5000, tripMoves, planned), [{ name: "テスト帰省", short: 3000 }]);
  assert.deepEqual(transferShortfalls("other", 5000, tripMoves, planned), []);
});

test("移す：1回きりが0円になったら閉じるか聞く（くり返し使う・ゆとりは聞かない）", () => {
  const once: Reserve = { ...makeBase(), id: "trip", name: "テスト旅行" };
  assert.equal(shouldOfferCloseAfterTransfer(once, 0), true);
  assert.equal(shouldOfferCloseAfterTransfer(once, 100), false);
  assert.equal(shouldOfferCloseAfterTransfer({ ...once, repeat: true }, 0), false);
  assert.equal(shouldOfferCloseAfterTransfer(yutori(), 0), false);
  assert.equal(shouldOfferCloseAfterTransfer({ ...once, closedAt: T1 }, 0), false);
});

test("移したあとゆとりから払える（残高に移した分が入る）", () => {
  const moves = [...tripMoves, ...planTransfer({ fromId: "trip", toId: YUTORI_ID, amount: 3000, date: TODAY, transferId: "tf1", makeBase })];
  const t = tx("t1", { reserveId: YUTORI_ID, amount: 5000 });
  const sync = planSpendSync(t, moves, NOW, makeBase);
  assert.equal(sync[0].amount, 3000); // ゆとりの残高まで
});

// ---- バックアップ・追加インポート ----

test("バックアップ：ゆとりの設定と新しい任意項目を受け付け、無い古いバックアップも読める", () => {
  const d = sampleData();
  d.reserves = [...d.reserves, yutori()];
  d.reserveMoves = [
    ...d.reserveMoves,
    { ...makeBase(), id: yutoriWeekMoveId("2026-11-02"), reserveId: YUTORI_ID, date: "2026-11-09", amount: 500, kind: "assign", weekStart: "2026-11-02" },
    ...planTransfer({ fromId: "rs1", toId: YUTORI_ID, amount: 100, date: TODAY, transferId: "tf1", makeBase }),
  ];
  const file = viaJson(buildBackup(d, defaultSettings(), "2026-11-18T09:00:00.000Z"));
  assert.equal(validateBackup(file).ok, true);
  assert.equal(validateBackup(viaJson(buildBackup(sampleData(), defaultSettings(), "2026-11-18T09:00:00.000Z"))).ok, true); // 新項目なし
});

test("バックアップ：形が違う新しい項目はエラー", () => {
  const bad = (mutate: (d: ReturnType<typeof sampleData>) => void) => {
    const d = sampleData();
    d.reserves = [yutori()];
    mutate(d);
    return validateBackup(viaJson(buildBackup(d, defaultSettings(), "2026-11-18T09:00:00.000Z")));
  };
  const r1 = bad((d) => { (d.reserves[0].yutori as unknown as Record<string, unknown>).since = "11/2"; });
  assert.equal(r1.ok, false);
  const r2 = bad((d) => { (d.reserves[0].yutori as unknown as Record<string, unknown>).autoWeekSurplus = "yes"; });
  assert.equal(r2.ok, false);
  const r3 = bad((d) => { d.reserveMoves[0].weekStart = "2026-13-40"; });
  assert.equal(r3.ok, false);
  const r4 = bad((d) => { (d.reserveMoves[0] as unknown as Record<string, unknown>).transferId = 5; });
  assert.equal(r4.ok, false);
});

test("追加インポート：固定idのゆとりは同じものとして扱い、2つにならない", () => {
  const existing = emptyData();
  existing.reserves = [yutori({}, { updatedAt: T0 })];
  const incomingData = emptyData();
  incomingData.reserves = [yutori({ subtractOverspend: true }, { updatedAt: T1 })];
  incomingData.reserveMoves = [{ ...makeBase(), id: yutoriWeekMoveId("2026-11-02"), reserveId: YUTORI_ID, date: "2026-11-09", amount: 500, kind: "assign", weekStart: "2026-11-02" }];
  const plan = planImport(viaJson(buildBackup(incomingData, defaultSettings(), "2026-11-18T09:00:00.000Z")), indexExisting(existing));
  assert.equal(plan.reserves.add.length, 0);
  assert.deepEqual(plan.reserves.update.map((r) => r.id), [YUTORI_ID]);
  assert.equal(plan.reserves.update[0].yutori?.subtractOverspend, true);
  assert.equal(plan.reserveMoves.add.length, 1);
});
