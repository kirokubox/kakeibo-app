import assert from "node:assert/strict";
import test from "node:test";
import { parseBackup, buildBackup, validateBackup } from "../src/backup.js";
import { categoryRouteFor, targetListGroups, withMonthlyTarget, childTargetSummary } from "../src/categoryLogic.js";
import { defaultSettings } from "../src/constants.js";
import { paydayDiffMessage, paydayDiffNotes, paydayDiffers, settingsFollowingPayroll, withPaydayDiffOk } from "../src/payrollLogic.js";
import { usesReserves, YUTORI_ID } from "../src/reserveLogic.js";
import { startOf } from "../src/settingsTarget.js";
import type { Payroll, Reserve, ReserveMove } from "../src/types.js";
import { T0, category, emptyData, sampleData, viaJson } from "./fixtures.js";

// ---- 1-1 設定の中の画面を外から直接開く ----

test("設定を開く先の指定なしは一番上で、戻るは今までどおり（直接ではない）", () => {
  const s = startOf(null);
  assert.equal(s.direct, false);
  assert.equal(s.sheet, null);
  assert.equal(s.budgetPage, null);
  assert.equal(s.categories, null);
  assert.equal(s.inputPage, null);
});

test("開く先ごとに、設定の画面の初期状態になる（直接開いたので戻るは元の画面へ）", () => {
  assert.deepEqual(startOf({ page: "payday" }).sheet, "payday");
  assert.deepEqual(startOf({ page: "defenseFund" }).sheet, "fund");
  assert.equal(startOf({ page: "budgetRule" }).budgetPage, "rule");
  assert.equal(startOf({ page: "dayTypeCalendar" }).budgetPage, "calendar");
  assert.equal(startOf({ page: "targets" }).budgetPage, "targets");
  assert.equal(startOf({ page: "data" }).scrollTo, "data");
  assert.deepEqual(startOf({ page: "favorites" }).inputPage, { page: "favorites" });
  assert.deepEqual(startOf({ page: "recurring" }).inputPage, { page: "recurring" });
  assert.deepEqual(startOf({ page: "recurring", recurringId: "r1" }).inputPage, { page: "recurring", recurringId: "r1" });
  assert.deepEqual(startOf({ page: "payroll", payrollId: "p1" }).inputPage, { page: "payroll", payrollId: "p1" });
  assert.deepEqual(startOf({ page: "payroll", newTemplate: true }).inputPage, { page: "payroll", newTemplate: true });
  assert.deepEqual(startOf({ page: "categories", kind: "expense", leafId: "c1" }).categories, { kind: "expense", leafId: "c1" });
  for (const t of [{ page: "payday" }, { page: "targets" }, { page: "favorites" }, { page: "categories", kind: "income" }] as const) {
    assert.equal(startOf(t).direct, true);
  }
});

test("分類の開く先：小分類の編集・大分類・小分類の追加・大分類の追加。無くなっていたら null", () => {
  const cats = [category("g1"), category("l1", { parentId: "g1" }), category("gone", { parentId: "g1", deletedAt: T0 })];
  assert.deepEqual(categoryRouteFor(cats, { leafId: "l1" }), { page: "leaf", parentId: "g1", leafId: "l1", exit: true });
  assert.deepEqual(categoryRouteFor(cats, { leafId: "g1" }), { page: "group", parentId: "g1", exit: true });
  assert.deepEqual(categoryRouteFor(cats, { groupId: "g1" }), { page: "group", parentId: "g1", exit: true });
  assert.deepEqual(categoryRouteFor(cats, { newLeafIn: "g1" }), { page: "leaf", parentId: "g1", leafId: null, exit: true });
  assert.deepEqual(categoryRouteFor(cats, { newGroup: true }), { page: "group", parentId: null, exit: true });
  assert.equal(categoryRouteFor(cats, { leafId: "gone" }), null);
  assert.equal(categoryRouteFor(cats, { groupId: "nothing" }), null);
  assert.equal(categoryRouteFor(cats, {}), null);
});

// ---- 2 目安の一覧 ----

test("目安の一覧：支出の大分類→小分類の並び。非表示・収入・削除済みは出さない", () => {
  const cats = [
    category("g1", { order: 1 }),
    category("g2", { order: 0, monthlyTarget: 30000 }),
    category("l1", { parentId: "g1", order: 0, monthlyTarget: 10000 }),
    category("l2", { parentId: "g1", order: 1, monthlyTarget: 5000 }),
    category("l3", { parentId: "g1", order: 2, monthlyTarget: 99999, hidden: true }),
    category("l4", { parentId: "g2", order: 0, monthlyTarget: 40000 }),
    category("gh", { hidden: true }),
    category("inc", { kind: "income" }),
    category("del", { deletedAt: T0 }),
  ];
  const list = targetListGroups(cats);
  assert.deepEqual(list.map((g) => g.parent.id), ["g2", "g1"]);
  assert.deepEqual(list[1].children.map((c) => c.id), ["l1", "l2"]);
  // 大分類の目安が空で小分類に目安がある：合計を薄く出す（超えの知らせは出さない）
  assert.equal(list[1].showSum, true);
  assert.equal(list[1].total, 15000);
  assert.equal(list[1].over, 0);
  // 小分類の合計が大分類の目安を超えた：v1.8.0 と同じ計算
  assert.equal(list[0].over, 10000);
  assert.equal(list[0].showSum, false);
  assert.equal(list[0].over, childTargetSummary(list[0].children, 30000).over);
});

test("目安は、一覧で直しても分類の編集で直しても同じ値（空欄・0は目安なし）", () => {
  const c = category("l1", { parentId: "g1" });
  const set = withMonthlyTarget(c, 12000);
  assert.equal(set.monthlyTarget, 12000);
  const cleared = withMonthlyTarget(set, null);
  assert.equal("monthlyTarget" in cleared, false);
  assert.equal("monthlyTarget" in withMonthlyTarget(set, 0), false);
  assert.equal("monthlyTarget" in withMonthlyTarget(set, -5), false);
  // 一覧に出る値は保存した値そのもの
  assert.equal(targetListGroups([category("g1"), withMonthlyTarget(c, 7000)])[0].children[0].monthlyTarget, 7000);
});

// ---- 5 かんたん表示の取り置き ----

function reserve(id: string, extra: Partial<Reserve> = {}): Reserve {
  return { id, createdAt: T0, updatedAt: T0, deletedAt: null, name: `テスト${id}`, ...extra };
}
function move(reserveId: string, amount: number, kind: ReserveMove["kind"] = "assign"): ReserveMove {
  return { id: `m-${reserveId}-${amount}-${kind}`, createdAt: T0, updatedAt: T0, deletedAt: null, reserveId, date: "2026-10-05", amount, kind };
}

test("かんたん表示の取り置きの行：ゆとり以外の取り置きがある、またはゆとりに残高があるときだけ", () => {
  assert.equal(usesReserves([], []), false);
  assert.equal(usesReserves([reserve(YUTORI_ID, { yutori: { autoWeekSurplus: true, subtractOverspend: true, since: "2026-10-01" } })], []), false);
  assert.equal(usesReserves([reserve(YUTORI_ID)], [move(YUTORI_ID, 3000)]), true);
  assert.equal(usesReserves([reserve(YUTORI_ID)], [move(YUTORI_ID, 3000), move(YUTORI_ID, 3000, "release")]), false);
  assert.equal(usesReserves([reserve("rs1")], []), true);
  assert.equal(usesReserves([reserve("rs1", { closedAt: "2026-11-01" })], []), false);
  assert.equal(usesReserves([reserve("rs1", { deletedAt: T0 })], []), false);
});

// ---- 6 給料日 ----

function payroll(extra: Partial<Payroll> = {}): Payroll {
  return { ...sampleData().payrolls[0], ...extra };
}
const settings25 = { payday: 25, paydayHolidayShift: "before" as const };

test("給料日：設定と同じなら聞かない。支給日か休日ならが違えば聞く", () => {
  assert.equal(paydayDiffers(payroll(), settings25), false);
  assert.equal(paydayDiffers(payroll({ day: 24 }), settings25), true);
  assert.equal(paydayDiffers(payroll({ holidayShift: "after" }), settings25), true);
});

test("給料日：「このままにする」を選んだひな形と、賞与のように支給月を決めたひな形は聞かない", () => {
  const p = payroll({ day: 24 });
  assert.equal(paydayDiffers(withPaydayDiffOk(p), settings25), false);
  assert.equal(paydayDiffers(payroll({ day: 10, months: [6, 12] }), settings25), false);
});

test("給料日：設定の行の下の知らせ（給料明細『○○』は24日）。削除済み・同じ日・「このままにする」は出さない", () => {
  const list = [payroll({ name: "本業", day: 24 }), payroll({ id: "p2", name: "副業", day: 10, paydayDiffOk: true }), payroll({ id: "p3", name: "同じ" }), payroll({ id: "p4", name: "消した", day: 1, deletedAt: T0 }), payroll({ id: "p5", name: "月末", day: 31 })];
  assert.deepEqual(paydayDiffNotes(list, settings25), ["給料明細『本業』は24日", "給料明細『月末』は末日"]);
  assert.equal(paydayDiffMessage(settings25), "予算の区切りの給料日（毎月25日）と違います");
});

test("給料日：「区切りもこの日にする」は設定の給料日と休日ならをひな形に合わせる（ほかの設定は変えない）", () => {
  const s = { ...defaultSettings(), payday: 25, paydayHolidayShift: "before" as const, defenseFund: 123 };
  const next = settingsFollowingPayroll(s, payroll({ day: 20, holidayShift: "after" }));
  assert.equal(next.payday, 20);
  assert.equal(next.paydayHolidayShift, "after");
  assert.equal(next.defenseFund, 123);
  assert.equal(s.payday, 25);
});

test("バックアップ：印を持つひな形も、持たない古いひな形も読めて、書き出し直しても壊れない", () => {
  const d = sampleData();
  d.payrolls = [{ ...d.payrolls[0], paydayDiffOk: true }];
  const text = JSON.stringify(buildBackup(d, defaultSettings(), "2026-12-05T00:00:00.000Z"));
  const parsed = parseBackup(text);
  assert.equal(parsed.ok, true);
  if (parsed.ok) assert.equal(parsed.backup.payrolls[0].paydayDiffOk, true);
  // 古いバックアップ（印なし）
  const old = viaJson(buildBackup(sampleData(), defaultSettings(), "2026-12-05T00:00:00.000Z"));
  assert.equal(validateBackup(old).ok, true);
  assert.equal("paydayDiffOk" in old.payrolls[0], false);
  // 印の型が違えば拒否
  const bad = viaJson(old);
  (bad.payrolls[0] as unknown as Record<string, unknown>).paydayDiffOk = "yes";
  assert.equal(validateBackup(bad).ok, false);
  assert.ok(emptyData());
});
