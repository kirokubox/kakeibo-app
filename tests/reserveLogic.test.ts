import assert from "node:assert/strict";
import test from "node:test";
import {
  afterSpendOffer,
  closedReleases,
  assignWarning,
  lastSpend,
  assignCandidates,
  reserveTypeLabel,
  balanceOf,
  moveHistory,
  netPayAmount,
  overflowOf,
  planSpendSync,
  reserveBalances,
  spendByTx,
  splitReserves,
  targetParts,
  needsAttention,
  reservePickerGroups,
  totalReserveBalance,
  validateAssign,
  validateReserveDraft,
  validateRelease,
} from "../src/reserveLogic.js";
import type { Reserve, ReserveMove } from "../src/types.js";
import { T0, T1, tx } from "./fixtures.js";

const reserve = (id: string, extra: Partial<Reserve> = {}): Reserve => ({ id, createdAt: T0, updatedAt: T0, deletedAt: null, name: `テスト取り置き${id}`, ...extra });
const move = (id: string, reserveId: string, kind: ReserveMove["kind"], amount: number, date = "2026-10-05", txId?: string, extra: Partial<ReserveMove> = {}): ReserveMove => ({
  id, createdAt: T0, updatedAt: T0, deletedAt: null, reserveId, kind, amount, date, ...(txId ? { txId } : {}), ...extra,
});
let seq = 0;
const makeBase = () => ({ id: `n${++seq}`, createdAt: T1, updatedAt: T1, deletedAt: null });

test("0円の取り置きは使う月だけ注意し、目標の重複表示を避ける", () => {
  const r = reserve("r1", { targetAmount: 3000, targetMonth: "2026-12" });
  assert.deepEqual(targetParts(r, 0), { label: "目標", target: 3000, left: null });
  assert.equal(needsAttention(r, 0, "2026-12-04"), true);
  assert.equal(needsAttention(r, 0, "2027-01-01"), false);
  assert.equal(needsAttention(reserve("r2", { targetMonth: "2027-01" }), 0, "2026-12-04"), false);
  assert.equal(needsAttention(reserve("r3", { targetMonth: "2026-12", closedAt: T1 }), 0, "2026-12-04"), false);
  assert.equal(needsAttention(reserve("r4", { targetMonth: "2026-12", repeat: true }), 0, "2026-12-04"), true);
  assert.equal(targetParts(reserve("r5", { targetAmount: 3000, closedAt: T1 }), 1000)?.left, null);
});

test("払う取り置きは残高ありを先にし、選択中と編集中は残す", () => {
  const reserves = [reserve("empty"), reserve("full"), reserve("selected")];
  const moves = [move("m1", "full", "assign", 500), move("m2", "selected", "assign", 200), move("m3", "selected", "spend", 200, "2026-12-01", "tx1")];
  const groups = reservePickerGroups(reserves, moves, "empty");
  assert.deepEqual(groups.available.map((r) => r.id), ["empty", "full"]);
  assert.deepEqual(groups.empty.map((r) => r.id), ["selected"]);
  assert.deepEqual(reservePickerGroups(reserves, moves, null, "tx1").available.map((r) => r.id), ["full", "selected"]);
});

test("取り置きの残高 = 入れた − 戻した − 使った(削除済みは除く)", () => {
  const moves = [
    move("a", "r1", "assign", 30000),
    move("b", "r1", "release", 5000),
    move("c", "r1", "spend", 8000, "2026-10-10", "t1"),
    move("d", "r1", "assign", 99999, "2026-10-11", undefined, { deletedAt: T1 }),
    move("e", "r2", "assign", 4000),
  ];
  const balances = reserveBalances(moves);
  assert.equal(balances.get("r1"), 17000);
  assert.equal(balances.get("r2"), 4000);
  assert.equal(balanceOf("r1", moves), 17000);
  assert.equal(balanceOf("r1", moves, "t1"), 25000); // その支出の分を無かったことにする
  assert.equal(balanceOf("r9", moves), 0);
  // 合計：削除した取り置きは数えない。閉じていても残高があれば数える
  const reserves = [reserve("r1", { closedAt: T1 }), reserve("r2"), reserve("r3", { deletedAt: T1 })];
  assert.equal(totalReserveBalance(reserves, [...moves, move("f", "r3", "assign", 1000)]), 21000);
  assert.deepEqual([...spendByTx(moves)], [["t1", 8000]]);
});

test("残高が0未満にならない数え方(取り置きごとに0未満は0)", () => {
  const moves = [move("a", "r1", "assign", 1000), move("b", "r1", "spend", 3000, "2026-10-05", "t1"), move("c", "r2", "assign", 500)];
  assert.equal(balanceOf("r1", moves), 0);
  assert.equal(totalReserveBalance([reserve("r1"), reserve("r2")], moves), 500);
});

test("入れる・戻すの入力チェック", () => {
  assert.equal(validateAssign(1), null);
  assert.ok(validateAssign(0));
  assert.ok(validateAssign(null));
  assert.equal(validateRelease(5000, 5000), null);
  assert.ok(validateRelease(5001, 5000));
  assert.ok(validateRelease(0, 5000));
  // 使える額より多く入れるときは案内を出す(入れることはできる)
  assert.equal(assignWarning(5000, 8000), null);
  assert.equal(assignWarning(12000, 8000), "入れると、使える額が−4,000円になります");
  assert.equal(assignWarning(12000, null), null);
});

test("取り置きの作成のチェック(名前・重複・目標額・使う月)", () => {
  const list = [reserve("r1", { name: "テスト旅行" }), reserve("r2", { name: "削除済み", deletedAt: T1 })];
  assert.equal(validateReserveDraft({ name: "車検", targetAmount: null, targetMonth: "" }, list), null);
  assert.equal(validateReserveDraft({ name: "車検", targetAmount: 80000, targetMonth: "2027-03" }, list), null);
  assert.ok(validateReserveDraft({ name: " ", targetAmount: null, targetMonth: "" }, list));
  assert.ok(validateReserveDraft({ name: "テスト旅行", targetAmount: null, targetMonth: "" }, list));
  assert.equal(validateReserveDraft({ name: "テスト旅行", targetAmount: null, targetMonth: "" }, list, "r1"), null);
  assert.equal(validateReserveDraft({ name: "削除済み", targetAmount: null, targetMonth: "" }, list), null);
  assert.ok(validateReserveDraft({ name: "車検", targetAmount: 0, targetMonth: "" }, list));
  assert.ok(validateReserveDraft({ name: "車検", targetAmount: null, targetMonth: "2027-13" }, list));
});

test("取り置きから払う：支出に合わせて「使った」を作る(立替があっても全額、残高まで。v1.2.0)", () => {
  const moves = [move("a", "r1", "assign", 10000)];
  // 立替 1,000円があっても、取り置きからは全額 6,000円を引く（立替分は未回収の立替として残る）
  const t = tx("t1", { amount: 6000, reserveId: "r1", reimbursement: { counterparty: "テスト花子", amount: 1000 }, date: "2026-10-12" });
  const created = planSpendSync(t, moves, T1, makeBase);
  assert.equal(created.length, 1);
  assert.equal(created[0].kind, "spend");
  assert.equal(created[0].amount, 6000);
  // 全額を立て替えても取り置きが減る（以前は 0円で減らなかった）
  const all = planSpendSync(tx("t3", { amount: 8000, reserveId: "r1", reimbursement: { counterparty: "テスト会社", amount: 8000 } }), moves, T1, makeBase);
  assert.equal(all[0].amount, 8000);
  assert.equal(created[0].txId, "t1");
  assert.equal(created[0].reserveId, "r1");
  assert.equal(created[0].date, "2026-10-12");
  assert.equal(netPayAmount(6000, { amount: 1000 }), 5000);
  // 払いすぎ：残高 10,000円まで(こえた分は普通の変動費)
  const over = planSpendSync(tx("t2", { amount: 14000, reserveId: "r1" }), moves, T1, makeBase);
  assert.equal(over[0].amount, 10000);
  assert.equal(overflowOf(14000, 10000), 4000);
  assert.equal(overflowOf(8000, 10000), 0);
});

test("取り置きから払う：明細を直したら合わせて直す・外したり消したりしたら消す", () => {
  const existing = move("s1", "r1", "spend", 5000, "2026-10-12", "t1");
  const moves = [move("a", "r1", "assign", 10000), existing];
  // 同じ内容なら何も書かない
  assert.deepEqual(planSpendSync(tx("t1", { amount: 5000, reserveId: "r1", date: "2026-10-12" }), moves, T1, makeBase), []);
  // 金額を変えた：同じ出し入れを更新(残高の計算では自分の分を除くので 10,000円まで使える)
  const changed = planSpendSync(tx("t1", { amount: 7000, reserveId: "r1", date: "2026-10-12" }), moves, T1, makeBase);
  assert.equal(changed.length, 1);
  assert.equal(changed[0].id, "s1");
  assert.equal(changed[0].amount, 7000);
  // 日付を変えた
  assert.equal(planSpendSync(tx("t1", { amount: 5000, reserveId: "r1", date: "2026-10-13" }), moves, T1, makeBase)[0].date, "2026-10-13");
  // 取り置きを外した・収入に変えた・削除した：論理削除
  for (const t of [tx("t1", { amount: 5000, date: "2026-10-12" }), tx("t1", { type: "income", reserveId: "r1" }), tx("t1", { reserveId: "r1", deletedAt: T1 })]) {
    const removed = planSpendSync(t, moves, T1, makeBase);
    assert.equal(removed.length, 1);
    assert.equal(removed[0].id, "s1");
    assert.equal(removed[0].deletedAt, T1);
  }
  // 別の取り置きに付け替えた
  const moved = planSpendSync(tx("t1", { amount: 5000, reserveId: "r2", date: "2026-10-12" }), [...moves, move("b", "r2", "assign", 6000)], T1, makeBase);
  assert.equal(moved[0].reserveId, "r2");
  // 無関係な支出は何もしない
  assert.deepEqual(planSpendSync(tx("zz", { amount: 100 }), moves, T1, makeBase), []);
});

test("閉じるときの戻し・一覧の並び・履歴・目標の言葉", () => {
  const list = [
    reserve("a", { name: "あ", targetMonth: "2027-05", createdAt: T0 }),
    reserve("b", { name: "い", createdAt: T0 }),
    reserve("c", { name: "う", targetMonth: "2027-03", createdAt: T1 }),
    reserve("d", { name: "え", closedAt: T1 }),
    reserve("e", { deletedAt: T1 }),
  ];
  const { open, closed } = splitReserves(list);
  assert.deepEqual(open.map((r) => r.id), ["c", "a", "b"]); // 使う月の近い順、月なしは後ろ
  assert.deepEqual(closed.map((r) => r.id), ["d"]);
  // 閉じるとき「戻す」を選ぶと、残高ぶんの release で 0 になる
  const moves = [move("m1", "a", "assign", 12000)];
  const release = move("m2", "a", "release", balanceOf("a", moves), "2026-10-26");
  assert.equal(balanceOf("a", [...moves, release]), 0);
  // 履歴は新しい順
  const history = moveHistory("a", [move("x1", "a", "assign", 1, "2026-10-01"), move("x2", "a", "assign", 1, "2026-10-09"), move("x3", "z", "assign", 1)]);
  assert.deepEqual(history.map((m) => m.id), ["x2", "x1"]);
  assert.deepEqual(targetParts(reserve("t", { targetAmount: 50000 }), 20000), { label: "目標", target: 50000, left: 30000 });
  assert.deepEqual(targetParts(reserve("t", { targetAmount: 50000 }), 50000), { label: "目標", target: 50000, left: 0 });
  assert.equal(targetParts(reserve("t"), 100), null);
});

test("くり返し使う取り置き：種類の名前と、目標額を1回分として表示する", () => {
  assert.equal(reserveTypeLabel(reserve("a")), "1回きり");
  assert.equal(reserveTypeLabel(reserve("a", { repeat: true })), "くり返し使う");
  assert.equal(targetParts(reserve("a", { repeat: true, targetAmount: 6000 }), 2000)?.label, "1回分");
  assert.equal(targetParts(reserve("a", { targetAmount: 6000 }), 2000)?.label, "目標");
});

test("くり返し使う取り置き：目標額まで足りない額が、入れる額の候補に出る。1回きり・目標なし・足りているときは出ない", () => {
  assert.equal(assignCandidates(reserve("a", { repeat: true, targetAmount: 6000 }), 500, "saving")[0]?.amount ?? 0, 5500);
  assert.equal(assignCandidates(reserve("a", { repeat: true, targetAmount: 6000 }), 7000, "saving")[0]?.amount ?? 0, 0);
  assert.equal(assignCandidates(reserve("a", { repeat: true }), 0, "saving")[0]?.amount ?? 0, 0);
  assert.equal(assignCandidates(reserve("a", { targetAmount: 6000 }), 0, "saving")[0]?.amount ?? 0, 0);
});

test("前回使った日と額：いちばん新しい日の「使った」の合計。削除済み・ほかの取り置きは除く", () => {
  const moves = [
    move("m1", "a", "spend", 5000, "2026-09-01", "t1"),
    move("m2", "a", "spend", 3000, "2026-10-20", "t2"),
    move("m3", "a", "spend", 1000, "2026-10-20", "t3"),
    move("m4", "a", "spend", 9000, "2026-10-30", "t4", { deletedAt: T1 }),
    move("m5", "b", "spend", 9000, "2026-10-31", "t5"),
    move("m6", "a", "assign", 9000, "2026-10-31"),
  ];
  assert.deepEqual(lastSpend("a", moves), { date: "2026-10-20", amount: 4000 });
  assert.equal(lastSpend("c", moves), null);
});

test("1回きりから払ったあとの案内：残りがあれば戻して閉じる、使い切ったら閉じる。くり返し・閉じたものには出さない", () => {
  assert.deepEqual(afterSpendOffer(reserve("a"), 1200), { kind: "releaseClose", balance: 1200 });
  assert.deepEqual(afterSpendOffer(reserve("a"), 0), { kind: "close" });
  assert.equal(afterSpendOffer(reserve("a", { repeat: true }), 1200), null);
  assert.equal(afterSpendOffer(reserve("a", { closedAt: T1 }), 1200), null);
});

test("閉じた取り置きの残りは使える額へ戻す（v3.7.0）", () => {
  const T = "2026-01-01T00:00:00.000Z";
  const r = (id: string, extra: Record<string, unknown> = {}) => ({ id, createdAt: T, updatedAt: T, deletedAt: null, name: `テスト${id}`, ...extra });
  const m = (id: string, reserveId: string, kind: "assign" | "release" | "spend", amount: number) =>
    ({ id, createdAt: T, updatedAt: T, deletedAt: null, reserveId, kind, amount, date: "2026-11-01" });
  const reserves = [r("open"), r("closedLeft", { closedAt: T }), r("closedEmpty", { closedAt: T }), r("deleted", { closedAt: T, deletedAt: T })];
  const moves = [
    m("1", "open", "assign", 5000),
    m("2", "closedLeft", "assign", 7000), m("3", "closedLeft", "spend", 2000),
    m("4", "closedEmpty", "assign", 3000), m("5", "closedEmpty", "release", 3000),
    m("6", "deleted", "assign", 4000),
  ];
  let n = 0;
  const out = closedReleases(reserves, moves, "2026-12-08", () => ({ id: `new${++n}`, createdAt: T, updatedAt: T, deletedAt: null }));
  assert.deepEqual(out.map((x) => [x.reserveId, x.kind, x.amount, x.date]), [["closedLeft", "release", 5000, "2026-12-08"]]);
  // 戻したあとは何もしない（2回目に開いたとき）
  assert.deepEqual(closedReleases(reserves, [...moves, ...out], "2026-12-08", () => ({ id: "x", createdAt: T, updatedAt: T, deletedAt: null })), []);
});
