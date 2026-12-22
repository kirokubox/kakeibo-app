// v4.9.0：目的別のお金（種類・週の余りの行き先・予定の一部支払い）。架空の金額だけを使う
import assert from "node:assert/strict";
import test from "node:test";
import { buildBackup, validateBackup } from "../src/backup.js";
import type { BudgetSettings } from "../src/budgetLogic.js";
import { defaultSettings } from "../src/constants.js";
import { indexExisting, missingSurplusReserves, planImport, recordsToWrite, settingsAfterImport } from "../src/importPreview.js";
import { applyPartial, canSettle, completePlanned, doneCandidates, linkedOpenPlanned, partialsChanged, plannedAfterPayment, plannedRemaining, planSetAside, refreshPartials, reopenWithNext } from "../src/plannedLogic.js";
import { afterSpendOffer, assignCandidates, balanceOf, closedReleases, needsAttention, overdueReserves, planSpendRestore, planSpendSync, reserveBalances, reserveSpentIn, savingPhase, targetParts, YUTORI_ID } from "../src/reserveLogic.js";
import type { PlannedExpense, Reserve, ReserveMove, Settings, Transaction } from "../src/types.js";
import { migrateWeekSurplus, planWeekSurplus, reopenReserve, stampImportedWeeks, surplusChoices, surplusNotices, weekMoveId, withSurplusChoice } from "../src/weekSurplusLogic.js";
import { emptyData, T0, T1, sampleData, tx, viaJson } from "./fixtures.js";

let seq = 0;
const makeBase = () => ({ id: `n${++seq}`, createdAt: T0, updatedAt: T0, deletedAt: null });
const NOW = "2026-12-01T09:00:00.000Z";
const at = (n: number) => `2026-10-01T00:00:${String(n).padStart(2, "0")}.000Z`;
const reserve = (id: string, extra: Partial<Reserve> = {}): Reserve => ({ ...makeBase(), id, name: `テスト${id}`, repeat: true, ...extra });
/** n＝記録した順 */
const move = (n: number, reserveId: string, kind: ReserveMove["kind"], amount: number, extra: Partial<ReserveMove> = {}): ReserveMove =>
  ({ ...makeBase(), id: `m${n}`, createdAt: at(n), reserveId, kind, amount, date: "2026-10-05", ...extra });
const apply = <T extends { id: string }>(list: readonly T[], written: readonly T[]): T[] => {
  const map = new Map(list.map((x) => [x.id, x]));
  for (const x of written) map.set(x.id, x);
  return [...map.values()];
};

// ---- A 種類 ----

test("やりくり：前月の残り3万円＋今月2万円−3万5千円。残高1万5千円・使った額3万5千円、返金と立替は除く", () => {
  const span = { start: "2026-12-01", end: "2026-12-31" };
  const moves = [
    move(1, "a", "assign", 30000, { date: "2026-11-01" }), move(2, "a", "assign", 20000, { date: "2026-12-01" }),
    move(3, "a", "spend", 35000, { date: "2026-12-10", txId: "t1" }),
  ];
  const t1 = tx("t1", { date: "2026-12-10", amount: 35000, reserveId: "a" });
  assert.equal(balanceOf("a", moves), 15000);
  assert.equal(reserveSpentIn(moves, [t1], "a", span), 35000);
  // 5,000円の立替（回収前後で変わらない）
  assert.equal(reserveSpentIn(moves, [{ ...t1, reimbursement: { counterparty: "テスト太郎", amount: 5000 } }], "a", span), 30000);
  // 目的で払ったのは一部だけ（残りは使える額から）：払った額まで
  const part = [move(1, "a", "assign", 10000), move(2, "a", "spend", 10000, { date: "2026-12-10", txId: "t1" })];
  assert.equal(reserveSpentIn(part, [t1], "a", span), 10000);
  // 戻す・移す・前の月の支払い・消した明細は入らない
  assert.equal(reserveSpentIn([...moves, move(4, "a", "release", 3000, { date: "2026-12-11" })], [t1], "a", span), 35000);
  assert.equal(reserveSpentIn(moves, [{ ...t1, date: "2026-11-30" }], "a", span), 0);
  assert.equal(reserveSpentIn(moves, [{ ...t1, deletedAt: T1 }], "a", span), 0);
});

test("貯金の段階：貯め中→使い始め→使い切り→貯め直し。順番は記録した順", () => {
  const list = [move(1, "a", "assign", 60000)];
  assert.equal(savingPhase("a", list), "saving");
  list.push(move(2, "a", "spend", 20000));
  assert.equal(savingPhase("a", list), "spending");
  list.push(move(3, "a", "spend", 40000));
  assert.equal(savingPhase("a", list), "usedUp");
  list.push(move(4, "a", "assign", 5000));
  assert.equal(savingPhase("a", list), "saving");
  // 入れた日より前の日付の支払いを、あとから入れた
  assert.equal(savingPhase("a", [move(1, "a", "assign", 10000, { date: "2026-10-20" }), move(2, "a", "spend", 3000, { date: "2026-10-10" })]), "spending");
  assert.equal(savingPhase("a", [move(1, "a", "assign", 10000), move(2, "a", "release", 10000)]), "saving"); // 戻しただけは使い切りではない
});

test("貯金の表示：貯め中だけ「あと◯円」。使い始め・使い切りでは足りないと言わない。やりくりに目標は出さない", () => {
  const save = reserve("a", { purpose: "save", targetAmount: 60000, targetMonth: "2026-12" });
  assert.deepEqual(targetParts(save, 20000, "saving"), { label: "目標", target: 60000, left: 40000 });
  assert.equal(targetParts(save, 20000, "spending")?.left, null);
  assert.equal(needsAttention(save, 0, "2026-12-10", "saving"), true);
  assert.equal(needsAttention(save, 0, "2026-12-10", "usedUp"), false);
  assert.equal(targetParts({ ...save, purpose: "spend" }, 20000), null);
  assert.equal(needsAttention({ ...save, purpose: "spend" }, 0, "2026-12-10", "saving"), false);
});

test("入れる額の候補：やりくりは追加と補充を分ける。貯金は目標まで。使い始めたら出さない", () => {
  const spend = reserve("a", { purpose: "spend", monthlyGuide: 20000 });
  assert.deepEqual(assignCandidates(spend, 15000, "saving").map((c) => c.amount), [20000, 5000]);
  assert.deepEqual(assignCandidates(spend, 0, "saving").map((c) => c.amount), [20000]); // 同じ額は1つだけ
  assert.deepEqual(assignCandidates(spend, 25000, "saving").map((c) => c.amount), [20000]);
  assert.deepEqual(assignCandidates(reserve("b", { purpose: "spend", targetAmount: 9000 }), 0, "saving"), []);
  const save = reserve("c", { purpose: "save", targetAmount: 60000 });
  assert.deepEqual(assignCandidates(save, 20000, "saving").map((c) => c.amount), [40000]);
  assert.deepEqual(assignCandidates(save, 20000, "spending"), []);
  assert.deepEqual(assignCandidates({ ...save, closedAt: T1 }, 0, "saving"), []);
});

test("閉じ方：旧1回きりは種類を付けても今のまま。新しい貯金は案内だけ、やりくりは何も出さない", () => {
  const once = reserve("a", { purpose: "save" });
  delete once.repeat;
  assert.deepEqual(afterSpendOffer(once, 0), { kind: "close" });
  assert.deepEqual(afterSpendOffer(once, 100), { kind: "releaseClose", balance: 100 });
  assert.deepEqual(afterSpendOffer(reserve("b", { purpose: "save" }), 0), { kind: "suggestClose" });
  assert.equal(afterSpendOffer(reserve("b", { purpose: "save" }), 100), null);
  assert.equal(afterSpendOffer(reserve("c", { purpose: "spend" }), 0), null);
  assert.equal(afterSpendOffer(reserve("d"), 0), null); // 旧くり返し（未選択）
});

test("使う月を過ぎたお知らせ：貯金には出し、やりくり・未選択の旧くり返しには出さない", () => {
  const list = [reserve("a", { purpose: "save", targetMonth: "2026-10" }), reserve("b", { purpose: "spend", targetMonth: "2026-10" }), reserve("c", { targetMonth: "2026-10" })];
  const moves = ["a", "b", "c"].map((id, i) => move(i + 1, id, "assign", 1000));
  assert.deepEqual(overdueReserves(list, moves, "2026-12-01").map((o) => o.reserve.id), ["a"]);
});

test("予定出費から作るものは貯金で、自動では閉じない", () => {
  const p: PlannedExpense = { ...makeBase(), id: "p1", name: "テスト旅行", month: "2027-03", amount: 60000 };
  const plan = planSetAside(p, [], makeBase());
  const made = "reserve" in plan ? (plan.reserve as Reserve) : null;
  assert.equal(made?.purpose, "save");
  assert.equal(made?.repeat, true);
});

// ---- A 支払いの配分 ----

test("残高を超えて払ったあと、メモだけ直しても配分・残高は変わらない（金額を直したら合わせ直す）", () => {
  const t = tx("t1", { amount: 15000, reserveId: "a" });
  let moves = [move(1, "a", "assign", 10000)];
  moves = apply(moves, planSpendSync(t, moves, NOW, makeBase));
  assert.equal(balanceOf("a", moves), 0);
  moves = [...moves, move(9, "a", "assign", 20000)];
  assert.deepEqual(planSpendSync({ ...t, memo: "テスト" }, moves, NOW, makeBase, t), []);
  assert.equal(balanceOf("a", moves), 20000);
  const cut = apply(moves, planSpendSync({ ...t, amount: 4000 }, moves, NOW, makeBase, t));
  assert.equal(balanceOf("a", cut), 26000);
  // 残高0円で払った（目的の負担0円）明細も、メモを直しただけでは引かれない
  const zero = [move(1, "b", "assign", 5000)];
  const z = tx("t2", { amount: 3000, reserveId: "b" });
  assert.deepEqual(planSpendSync({ ...z, content: "テスト" }, zero, NOW, makeBase, z), []);
});

test("削除・編集の元に戻す：あとから入れたお金で配分し直さず、元の配分に戻す", () => {
  const t = tx("t1", { amount: 15000, reserveId: "a" });
  const before = [move(1, "a", "assign", 10000), move(2, "a", "spend", 10000, { txId: "t1" }), move(3, "a", "assign", 20000)];
  const removed = apply(before, planSpendSync({ ...t, deletedAt: NOW }, before, NOW, makeBase));
  assert.equal(balanceOf("a", removed), 30000);
  assert.equal(balanceOf("a", apply(removed, planSpendRestore(t, before, removed, NOW))), 20000);
  const other: Transaction = { ...t, reserveId: "b" };
  const moved = [...before, move(4, "b", "assign", 50000)];
  const edited = apply(moved, planSpendSync(other, moved, NOW, makeBase, t));
  assert.equal(balanceOf("b", edited), 35000);
  const back = apply(edited, planSpendRestore(t, moved, edited, NOW));
  assert.deepEqual([balanceOf("a", back), balanceOf("b", back)], [20000, 50000]);
});

test("閉じたものから払った明細を消して元に戻す：自動で使える額へ戻った分も取り消し、残高は0円のまま", () => {
  const r = reserve("a", { closedAt: T1 });
  const t = tx("t1", { amount: 8000, reserveId: "a" });
  const before = [move(1, "a", "assign", 8000), move(2, "a", "spend", 8000, { txId: "t1" })];
  let now = apply(before, planSpendSync({ ...t, deletedAt: NOW }, before, NOW, makeBase));
  now = [...now, ...closedReleases([r], now, "2026-12-01", makeBase)];
  assert.equal(balanceOf("a", now), 0);
  const back = apply(now, planSpendRestore(t, before, now, NOW, new Set(["a"])));
  assert.equal(balanceOf("a", back), 0);
  assert.equal(back.find((m) => m.id === "m2")?.deletedAt, null);
  assert.equal(back.find((m) => m.id === "m2")?.amount, 8000);
});

// ---- B 週の余り ----

const MANUAL: Settings = { ...defaultSettings(), budgetMode: "manual", budgetPlans: [{ from: "2026-01-01", rule: { kind: "perDay", amount: 1000 } }] };
const plan = (settings: Settings, reserves: Reserve[], reserveMoves: ReserveMove[], today: string, transactions: Transaction[] = []) =>
  planWeekSurplus({ reserves, reserveMoves, transactions, categories: [], snapshots: [], settings: settings as BudgetSettings, today, makeBase, now: NOW });
const daily = (id: string, date: string, amount: number) => tx(id, { date, amount, tag: "daily" });
/** 開いたとき1回ぶん */
const sync = (s: Settings, reserves: Reserve[], moves: ReserveMove[], today: string, txs: Transaction[] = []) => apply(moves, plan(s, reserves, moves, today, txs).reserveMoves);

test("旧設定の読み替え：オン→既存のゆとり、オフ・無し→残す。保存済みは変えない", () => {
  const old = (on: boolean): Reserve => reserve(YUTORI_ID, { yutori: { autoWeekSurplus: on, subtractOverspend: true, since: "2026-11-02" } });
  assert.deepEqual(migrateWeekSurplus(MANUAL, [old(true)]).weekSurplus, [{ from: "2026-11-02", reserveId: YUTORI_ID, subtractOverspend: true }]);
  assert.deepEqual(migrateWeekSurplus({ ...MANUAL, yutoriResumeFrom: "2026-11-16" }, [old(true)]).weekSurplus?.[0].from, "2026-11-16");
  assert.deepEqual(migrateWeekSurplus(MANUAL, [old(false)]).weekSurplus, []);
  assert.deepEqual(migrateWeekSurplus(MANUAL, []).weekSurplus, []);
  const kept = { ...MANUAL, weekSurplus: [] };
  assert.equal(migrateWeekSurplus(kept, [old(true)]), kept);
});

test("A→残す3週→B：前の週は動かず、残した週は後から作られない。変更は次の週から", () => {
  const a = reserve("a"), b = reserve("b");
  const all = [a, b];
  let s: Settings = withSurplusChoice(MANUAL, all, "2026-10-28", { reserveId: "a", subtractOverspend: false }); // 11-02 から a
  assert.deepEqual(s.weekSurplus, [{ from: "2026-11-02", reserveId: "a", subtractOverspend: false }]);
  let moves = sync(s, all, [], "2026-11-09");
  assert.equal(balanceOf("a", moves), 7000);
  s = withSurplusChoice(s, all, "2026-11-10", { reserveId: null, subtractOverspend: false }); // 11-16 から残す
  assert.equal(surplusChoices(s, all, "2026-11-10").current.reserveId, "a");
  moves = sync(s, all, moves, "2026-12-07");
  assert.equal(balanceOf("a", moves), 14000); // 11-02・11-09 の週だけ
  s = withSurplusChoice(s, all, "2026-12-01", { reserveId: "b", subtractOverspend: false }); // 12-07 から b
  moves = sync(s, all, moves, "2026-12-14");
  assert.deepEqual([balanceOf("a", moves), balanceOf("b", moves)], [14000, 7000]);
  assert.equal(moves.some((m) => m.weekStart! >= "2026-11-16" && m.weekStart! < "2026-12-07"), false);
  // 前の週の明細を後から入れても、その週の行き先（a）のまま直る
  moves = sync(s, all, moves, "2026-12-14", [daily("t1", "2026-11-03", 2000)]);
  assert.deepEqual([balanceOf("a", moves), balanceOf("b", moves)], [12000, 7000]);
});

test("同じ週に何度も選び直しても履歴は1件。元に戻せば増えない", () => {
  const all = [reserve("a"), reserve("b")];
  const s = withSurplusChoice(MANUAL, all, "2026-11-04", { reserveId: "a", subtractOverspend: false });
  const s2 = withSurplusChoice(s, all, "2026-11-05", { reserveId: "b", subtractOverspend: true });
  assert.deepEqual(s2.weekSurplus, [{ from: "2026-11-09", reserveId: "b", subtractOverspend: true }]);
  assert.deepEqual(withSurplusChoice(s2, all, "2026-11-05", { reserveId: null, subtractOverspend: false }).weekSurplus, []);
});

test("行き先を閉じると動かない。また使っても、閉じる前と閉じていた間の週は動かず、次の週から移る", () => {
  let s: Settings = withSurplusChoice(MANUAL, [reserve("b")], "2026-10-28", { reserveId: "b", subtractOverspend: true });
  const open = reserve("b");
  let moves = sync(s, [open], [], "2026-11-09");
  assert.equal(balanceOf("b", moves), 7000);
  const closed = { ...open, closedAt: T1 };
  moves = [...moves, ...closedReleases([closed], moves, "2026-11-10", makeBase)];
  const over = [daily("t1", "2026-11-03", 9000), daily("t2", "2026-11-12", 9000)]; // 閉じる前と、閉じている間の週が超える
  assert.deepEqual(plan(s, [closed], moves, "2026-11-30", over), { reserves: [], reserveMoves: [] });
  const again = reopenReserve(closed, "2026-12-02", "monday");
  assert.equal(again.closedAt, undefined);
  assert.equal(again.weekFixedBefore, "2026-12-07");
  moves = sync(s, [again], moves, "2026-12-07", over);
  assert.equal(balanceOf("b", moves), 0);
  moves = sync(s, [again], moves, "2026-12-14", over);
  assert.equal(balanceOf("b", moves), 7000);
  s = withSurplusChoice(s, [again], "2026-12-14", { reserveId: null, subtractOverspend: false });
  assert.equal(balanceOf("b", sync(s, [again], moves, "2026-12-28", over)), 14000); // 残すのは 12-21 の週から。12-14 の週はまだ b へ
});

test("新しく使う人：行き先を選ばなければ、何週たっても何も作らない。予算を使わない間も同じ", () => {
  assert.deepEqual(plan({ ...MANUAL, weekSurplus: [] }, [], [], "2027-06-01", [daily("t1", "2026-11-03", 100)]), { reserves: [], reserveMoves: [] });
  const s = withSurplusChoice(MANUAL, [reserve("a")], "2026-10-28", { reserveId: "a", subtractOverspend: false });
  assert.deepEqual(plan({ ...s, budgetMode: "none" }, [reserve("a")], [], "2026-12-01"), { reserves: [], reserveMoves: [] });
});

test("週の始まりを変えても、もう記録した日を二重に数えない", () => {
  const s = withSurplusChoice(MANUAL, [reserve("a")], "2026-10-28", { reserveId: "a", subtractOverspend: false });
  const moves = sync(s, [reserve("a")], [], "2026-11-16");
  assert.equal(moves.length, 2); // 11-02・11-09（〜11-15）
  const next = sync({ ...s, weekStart: "sunday" }, [reserve("a")], moves, "2026-11-23");
  assert.deepEqual(next.map((m) => m.weekStart), ["2026-11-02", "2026-11-09"]); // 11-15 始まりの週は1日重なる
});

test("自動の予算から自分で決める予算に変えても、前の週の余りは変わらない", () => {
  const span = { start: "2026-11-02", end: "2026-11-08" };
  const snapshots = [{ ...makeBase(), id: "s1", period: "week" as const, ...span, amount: 5000, basis: {} }];
  const auto: Settings = { ...defaultSettings(), weekSurplus: [{ from: "2026-11-02", reserveId: "a", subtractOverspend: false }] };
  const base = { reserves: [reserve("a")], transactions: [], categories: [], snapshots, today: "2026-11-18", makeBase, now: NOW };
  const moves = planWeekSurplus({ ...base, reserveMoves: [], settings: auto as BudgetSettings }).reserveMoves;
  assert.equal(moves[0].amount, 5000);
  const manual: Settings = { ...auto, budgetMode: "manual", budgetPlans: [{ from: "2026-11-16", rule: { kind: "perDay", amount: 2000 } }] };
  assert.deepEqual(planWeekSurplus({ ...base, reserveMoves: moves, settings: manual as BudgetSettings }).reserveMoves, []);
});

test("設定を含めない取り込み：週の記録は元の予算と決め方で計算し直し、取り込み先の設定は変えない", () => {
  const source: Settings = { ...MANUAL, weekSurplus: [{ from: "2026-11-02", reserveId: "a", subtractOverspend: true }] };
  const a = reserve("a");
  const moves = sync(source, [a], [], "2026-11-09").map(({ weekSubtract: _drop, ...m }) => m as ReserveMove);
  const target: Settings = { ...MANUAL, budgetPlans: [{ from: "2026-01-01", rule: { kind: "perDay", amount: 3000 } }], weekSurplus: [] };
  const stamped = stampImportedWeeks(moves, { settings: source, budgetSnapshots: [], reserves: [a] }, { settings: target, budgetSnapshots: [] });
  assert.equal(stamped[0].weekBudget, 7000);
  assert.equal(stamped[0].weekSubtract, true);
  assert.deepEqual(plan(target, [a], stamped, "2026-12-01").reserveMoves, []); // そのまま。新しい週も作らない
  const fixed = sync(target, [a], stamped, "2026-12-01", [daily("t1", "2026-11-03", 9000)]);
  assert.equal(reserveBalances(fixed).get("a"), -2000);
  assert.deepEqual(surplusNotices(target, [a], fixed, 0, "2026-12-01").map((n) => [n.kind, n.amount]), [["fill", 2000]]);
  // 同じ予算なら書き添えない
  assert.equal(stampImportedWeeks(moves, { settings: source, budgetSnapshots: [], reserves: [a] }, { settings: source, budgetSnapshots: [] })[0].weekBudget, undefined);
});

test("バックアップ：新しい項目が往復し、形が違えば読み込まない。無い古いファイルは読める", () => {
  const make = (mutate: (d: ReturnType<typeof sampleData>, s: Settings) => void) => {
    const d = sampleData();
    const s: Settings = { ...defaultSettings(), weekSurplus: [{ from: "2026-11-02", reserveId: "rs1", subtractOverspend: true }] };
    d.reserves[0] = { ...d.reserves[0], purpose: "spend", monthlyGuide: 20000, oldGuide: 6000, weekFixedBefore: "2026-11-02" };
    d.reserveMoves.push({ ...makeBase(), id: weekMoveId("2026-11-02"), reserveId: "rs1", date: "2026-11-09", amount: 1, kind: "assign", weekStart: "2026-11-02", weekSubtract: false, weekBudget: 7000 });
    d.plannedExpenses[0] = { ...d.plannedExpenses[0], partials: [{ txId: "t1", amount: 100 }] };
    mutate(d, s);
    return validateBackup(viaJson(buildBackup(d, s, NOW)));
  };
  const ok = make(() => undefined);
  assert.equal(ok.ok, true, ok.ok ? "" : ok.reason);
  if (ok.ok) {
    assert.equal(ok.backup.reserves[0].monthlyGuide, 20000);
    assert.equal(ok.backup.settings.weekSurplus?.length, 1);
  }
  const any = (v: unknown) => v as Record<string, unknown>;
  assert.equal(make((d) => { any(d.reserves[0]).purpose = "other"; }).ok, false);
  assert.equal(make((d) => { d.reserves[0].monthlyGuide = 0; }).ok, false);
  assert.equal(make((d) => { d.plannedExpenses[0].partials = [{ txId: "t1", amount: 1 }, { txId: "t1", amount: 2 }]; }).ok, false);
  assert.equal(make((_d, s) => { s.weekSurplus![0].reserveId = "missing"; }).ok, false);
  assert.equal(make((_d, s) => { s.weekSurplus!.push({ from: "2026-11-02", reserveId: null, subtractOverspend: false }); }).ok, false);
  assert.equal(validateBackup(viaJson(buildBackup(sampleData(), defaultSettings(), NOW))).ok, true);
});

// ---- C 予定の一部支払い ----

const trip = (extra: Partial<PlannedExpense> = {}): PlannedExpense => ({ ...makeBase(), id: "p1", name: "テスト旅行", month: "2027-03", amount: 60000, reserveId: "a", ...extra });

test("6万円の予定に2万円：残り4万円にする。同じ支払いで二度引かず、残りを払うと候補から出る額が変わる", () => {
  const t1 = tx("t1", { amount: 20000, reserveId: "a" });
  assert.equal(plannedRemaining(trip(), 20000), 40000);
  const once = applyPartial(trip(), t1, [trip()]);
  assert.equal(once?.amount, 40000);
  assert.deepEqual(once?.partials, [{ txId: "t1", amount: 20000 }]);
  assert.equal(applyPartial(once!, t1, [once!]), null);
  assert.equal(plannedAfterPayment(t1, [once!], {}), null);
  assert.deepEqual(linkedOpenPlanned("a", [once!, trip({ id: "p2", month: "2027-01" }), trip({ id: "p3", doneAt: T1 }), trip({ id: "p4", reserveId: "b" })]).map((p) => p.id), ["p2", "p1"]);
  assert.equal(plannedRemaining(once!, 40000), null); // 残り全部は「済み」
});

test("繰り返しのある予定では「残り」にしない（次回の金額が残りの額にならない）", () => {
  const p = trip({ repeatMonths: 12 });
  assert.equal(plannedRemaining(p, 20000), null);
  assert.equal(applyPartial(p, tx("t1", { amount: 20000 }), [p]), null);
});

test("引いた支払いが後で変わったら知らせ、予定を直して保存すると消える", () => {
  const p = trip({ amount: 40000, partials: [{ txId: "t1", amount: 20000 }] });
  const by = (t: Transaction) => new Map([[t.id, t]]);
  assert.equal(partialsChanged(p, by(tx("t1", { amount: 20000 }))), false);
  const changed = by(tx("t1", { amount: 15000 }));
  assert.equal(partialsChanged(p, changed), true);
  assert.equal(partialsChanged(refreshPartials(p, changed), changed), false);
  const gone = by(tx("t1", { amount: 20000, deletedAt: T1 }));
  assert.equal(partialsChanged(p, gone), true);
  assert.equal(refreshPartials(p, gone).partials, undefined);
});

// ---- 実装レビュー（13）の指摘 ----

/** 画面と同じ順で取り込む（書く前に行き先を確かめ、足りなければ何も書かない） */
const importInto = (device: ReturnType<typeof emptyData>, current: Settings, file: ReturnType<typeof buildBackup>, choice: { add: boolean; update: boolean; settings: boolean }) => {
  const records = recordsToWrite(planImport(file, indexExisting(device)), choice);
  const next = settingsAfterImport(current, file, choice.settings);
  const missing = missingSurplusReserves(next, device.reserves, records.reserves);
  if (missing.length > 0) return { missing, data: device, settings: current };
  const data = { ...device } as Record<string, { id: string }[]>;
  for (const [name, list] of Object.entries(records)) data[name] = apply(data[name], list as { id: string }[]);
  return { missing, data: data as unknown as typeof device, settings: next ?? current };
};
const reExport = (r: { data: ReturnType<typeof emptyData>; settings: Settings }) => validateBackup(viaJson(buildBackup(r.data, r.settings, NOW)));

test("指摘1：設定だけの取り込みで行き先が無ければ、書く前に止める。履歴の過去分だけ欠けても止める", () => {
  const history = [{ from: "2026-11-02", reserveId: "rs1", subtractOverspend: false }, { from: "2026-11-16", reserveId: null, subtractOverspend: false }, { from: "2026-11-30", reserveId: "rs2", subtractOverspend: false }];
  const file = buildBackup({ ...emptyData(), reserves: [reserve("rs1"), reserve("rs2")] }, { ...defaultSettings(), weekSurplus: history }, NOW);
  assert.equal(validateBackup(viaJson(file)).ok, true);
  const only = { add: false, update: false, settings: true };
  const none = importInto(emptyData(), defaultSettings(), file, only);
  assert.deepEqual(none.missing, ["rs1", "rs2"]);
  assert.equal(none.settings.weekSurplus, undefined);
  assert.equal(reExport(none).ok, true);
  // 今の行き先（rs2）はあるが、前の行き先（rs1）だけ無い
  const past = importInto({ ...emptyData(), reserves: [reserve("rs2")] }, defaultSettings(), file, only);
  assert.deepEqual(past.missing, ["rs1"]);
  assert.equal(past.settings.weekSurplus, undefined);
  // 「更新する」だけでは、無いものは足されない
  assert.deepEqual(importInto(emptyData(), defaultSettings(), file, { add: false, update: true, settings: true }).missing, ["rs1", "rs2"]);
});

test("指摘1：行き先が全部あれば設定だけでも入る（削除済みも可）。追加＋設定・設定なしも、再出力したものを読める", () => {
  const history = [{ from: "2026-11-02", reserveId: "rs1", subtractOverspend: false }];
  const file = buildBackup({ ...emptyData(), reserves: [reserve("rs1")] }, { ...defaultSettings(), weekSurplus: history }, NOW);
  for (const own of [reserve("rs1"), reserve("rs1", { deletedAt: T1 })]) {
    const r = importInto({ ...emptyData(), reserves: [own] }, defaultSettings(), file, { add: false, update: false, settings: true });
    assert.deepEqual([r.missing, r.settings.weekSurplus, reExport(r).ok], [[], history, true]);
  }
  const both = importInto(emptyData(), defaultSettings(), file, { add: true, update: true, settings: true });
  assert.deepEqual([both.missing, both.settings.weekSurplus, reExport(both).ok], [[], history, true]);
  const dataOnly = importInto(emptyData(), defaultSettings(), file, { add: true, update: true, settings: false });
  assert.deepEqual([dataOnly.missing, dataOnly.settings.weekSurplus, dataOnly.data.reserves.length, reExport(dataOnly).ok], [[], undefined, 1, true]);
});

test("指摘2：予定から開いて収入・振替に変えたら、全額・一部・繰り返しのどれでも予定に触らない", () => {
  for (const type of ["income", "transfer"] as const) {
    for (const p of [trip(), trip({ repeatMonths: 12 })]) {
      for (const amount of [20000, 60000, 70000]) {
        const t = tx("t1", { type, amount });
        assert.equal(plannedAfterPayment(t, [p], { plannedId: "p1" }), null);
        assert.equal(canSettle(t, [p]), false);
        assert.equal(applyPartial(p, t, [p]), null);
      }
    }
  }
  // 支出なら今まで通り：全額以上は聞かずに済み、一部は聞く
  assert.equal(plannedAfterPayment(tx("t1", { amount: 60000 }), [trip()], { plannedId: "p1" })?.kind, "done");
  assert.equal(plannedAfterPayment(tx("t1", { amount: 20000 }), [trip()], { plannedId: "p1" })?.kind, "ask");
  // 予定から開いたのに、その予定がもう済み：同じ目的の別の予定へ勝手に回さない
  assert.equal(plannedAfterPayment(tx("t1", { amount: 20000, reserveId: "a" }), [trip({ doneAt: T1 }), trip({ id: "p2" })], { plannedId: "p1" }), null);
});

test("指摘3：予定Aに使った明細の支払い元をBに変えても、予定Bには使えない（一部・全額）。取り消したら使える", () => {
  const b = trip({ id: "pb", name: "テスト車検", reserveId: "b" });
  const moved = tx("t1", { amount: 20000, reserveId: "b", date: "2027-03-10" });
  const from = { prevReserveId: "a" };
  // まだ使っていない明細：Bの候補に出る
  assert.deepEqual(plannedAfterPayment(moved, [trip(), b], from), { kind: "ask", candidates: [b] });
  assert.equal(applyPartial(b, moved, [trip(), b])?.amount, 40000);
  // 一部をAに充てた後
  const partA = applyPartial(trip(), tx("t1", { amount: 20000, reserveId: "a" }), [trip(), b])!;
  // 全額をAに充てた後
  const doneA = completePlanned(trip(), moved, NOW, makeBase(), true).done;
  for (const a of [partA, doneA]) {
    assert.equal(plannedAfterPayment(moved, [a, b], from), null);
    assert.equal(canSettle(moved, [a, b]), false); // 済みにするときも、保存の直前にこれで止める
    assert.equal(applyPartial(b, moved, [a, b]), null);
    assert.deepEqual(doneCandidates(b, [moved], [a, b]), []);
  }
  // Aの支払いを取り消した・Aを削除した後は使える
  const reopened = reopenWithNext(doneA, [doneA, b], NOW)[0];
  for (const a of [reopened, { ...partA, deletedAt: T1 }]) {
    assert.deepEqual(plannedAfterPayment(moved, [a, b], from), { kind: "ask", candidates: [b] });
    assert.deepEqual(doneCandidates(b, [moved], [a, b]), [moved]);
  }
});
