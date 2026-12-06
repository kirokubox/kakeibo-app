// v1.7.0：給料明細の行ごとの入る月・予定出費の繰り返し・見送り・数え直し（すべて架空データ）
import assert from "node:assert/strict";
import test from "node:test";
import { buildBackup, parseBackup, validateBackup } from "../src/backup.js";
import type { BudgetSettings } from "../src/budgetLogic.js";
import { defaultSettings } from "../src/constants.js";
import { buildOutlook, futurePeriods } from "../src/outlookLogic.js";
import type { OutlookData } from "../src/outlookLogic.js";
import { decideLineMonths, isLineMonth, lineMonthsText, newEntryDraft, validatePayroll } from "../src/payrollLogic.js";
import { completePlanned, futureOccurrences, reopenWithNext, repeatText, skipPlanned, validatePlannedDraft } from "../src/plannedLogic.js";
import { payrollForecast } from "../src/scheduleLogic.js";
import type { Payroll, PlannedExpense } from "../src/types.js";
import { T0, account, emptyData, sampleData, tx } from "./fixtures.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const S: BudgetSettings = { payday: 25, paydayHolidayShift: "before", defenseFund: 100000, budgetMonthBoundary: "payday" };

const payroll: Payroll = {
  id: "p1", createdAt: T0, updatedAt: T0, deletedAt: null, name: "テスト給与", accountId: "a1", day: 25, holidayShift: "before",
  lines: [
    { lineId: "l1", kind: "pay", categoryId: "c1", label: "基本給", amount: 300000 },
    { lineId: "l2", kind: "pay", categoryId: "c1", label: "テスト手当", amount: 60000, months: [4, 10] },
    { lineId: "l3", kind: "deduction", categoryId: "c1", label: "控除", amount: 50000 },
  ],
};

test("入る月：無ければ毎月、あれば選んだ月だけ。表示は「毎月」「4月・10月」", () => {
  assert.equal(isLineMonth({}, "2026-11"), true);
  assert.equal(isLineMonth({ months: [4, 10] }, "2026-10"), true);
  assert.equal(isLineMonth({ months: [4, 10] }, "2026-11"), false);
  assert.equal(lineMonthsText(undefined), "毎月");
  assert.equal(lineMonthsText([4, 10]), "4月・10月");
  // v1.10.0：支給する月を決めたひな形（賞与など）では「毎回」。支給月を全部選んだら毎回に戻す。支給月の外は落とす
  assert.equal(lineMonthsText(undefined, [6, 12]), "毎回");
  assert.equal(lineMonthsText([12], [6, 12]), "12月");
  assert.equal(decideLineMonths([6, 12], [6, 12]), undefined);
  assert.deepEqual(decideLineMonths([12], [6, 12]), [12]);
  assert.deepEqual(decideLineMonths([4, 12], [6, 12]), [12]);
  assert.equal(decideLineMonths([4], [6, 12]), undefined);
  assert.deepEqual(decideLineMonths([10, 4], undefined), [4, 10]);
});

test("毎月の入力：入る月の行だけ最初から ☑、ほかは外れて金額はひな形のまま", () => {
  const oct = newEntryDraft(payroll, "2026-10-05");
  assert.deepEqual(oct.lines.map((l) => l.enabled), [true, true, true]);
  const nov = newEntryDraft(payroll, "2026-11-05");
  assert.deepEqual(nov.lines.map((l) => l.enabled), [true, false, true]);
  assert.equal(nov.lines[1].amount, 60000);
});

test("見通しの手取り：入る月以外は、その行を入れない", () => {
  assert.equal(payrollForecast(payroll, "2026-10").takeHome, 310000);
  assert.equal(payrollForecast(payroll, "2026-11").takeHome, 250000);
  // 行に入る月が無い古いひな形は今までどおり毎月
  const old: Payroll = { ...payroll, lines: payroll.lines.map((l) => ({ ...l, months: undefined })) };
  assert.equal(payrollForecast(old, "2026-11").takeHome, 310000);
});

test("ひな形の保存前チェック：入る月は1〜12の重なりなし", () => {
  assert.equal(validatePayroll(payroll), null);
  const bad: Payroll = { ...payroll, lines: [{ ...payroll.lines[1], months: [0] } as Payroll["lines"][number]] };
  assert.match(validatePayroll(bad) ?? "", /入る月/);
});

const plan = (id: string, month: string, amount: number, extra: Partial<PlannedExpense> = {}): PlannedExpense => ({
  id, createdAt: T0, updatedAt: T0, deletedAt: null, name: `テスト予定${id}`, month, amount, ...extra,
});
const base = () => ({ id: "n1", createdAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-05T00:00:00.000Z", deletedAt: null });
const NOW = "2026-12-05T00:00:00.000Z";

test("予定出費の繰り返し：払うと次の1件。次の月は払った月から数える（ずらして別の月に払っても）", () => {
  const p = plan("a", "2026-12", 60000, { repeatMonths: 6, reserveId: "rs1" });
  const sameMonth = completePlanned(p, { id: "t1", date: "2026-12-20" }, NOW, base(), true);
  assert.equal(sameMonth.next?.month, "2027-06");
  assert.equal(sameMonth.next?.amount, 60000);
  assert.equal(sameMonth.next?.repeatMonths, 6);
  assert.equal(sameMonth.next?.reserveId, "rs1");
  assert.equal(sameMonth.done.nextId, "n1");
  assert.equal(sameMonth.done.doneTxId, "t1");
  // 1か月早く払った → 払った月（11月）から数え直す
  assert.equal(completePlanned(p, { id: "t2", date: "2026-11-30" }, NOW, base(), true).next?.month, "2027-05");
  // 明細なしは予定の月から
  assert.equal(completePlanned(p, null, NOW, base(), true).next?.month, "2027-06");
  // 閉じた取り置きは引き継がない
  assert.equal(completePlanned(p, null, NOW, base(), false).next?.reserveId, undefined);
});

test("繰り返しが無い予定出費は、払っても次を作らない", () => {
  const r = completePlanned(plan("a", "2026-12", 1000), { id: "t1", date: "2026-12-01" }, NOW, base(), true);
  assert.equal(r.next, undefined);
  assert.equal(r.done.nextId, undefined);
  assert.equal(r.done.doneAt, NOW);
});

test("見送り：明細は作らず月だけ進む。取り置きの結びはそのまま。繰り返しが無い・払い済みは見送れない", () => {
  const p = plan("a", "2026-12", 60000, { repeatMonths: 12, reserveId: "rs1" });
  const s = skipPlanned(p, NOW);
  assert.equal(s?.month, "2027-12");
  assert.equal(s?.reserveId, "rs1");
  assert.equal(s?.doneAt, undefined);
  assert.equal(s?.doneTxId, undefined);
  assert.equal(skipPlanned(plan("b", "2026-12", 1000), NOW), null);
  assert.equal(skipPlanned({ ...p, doneAt: T0 }, NOW), null);
});

test("ずらしたら数え直す：月を変えた予定出費は、変えた月から数えた分を次にする", () => {
  const p = plan("a", "2026-12", 60000, { repeatMonths: 6 });
  const moved = { ...p, month: "2027-01" };
  assert.equal(completePlanned(moved, null, NOW, base(), false).next?.month, "2027-07");
  assert.equal(skipPlanned(moved, NOW)?.month, "2027-07");
});

test("支払いの取り消し：手つかずの次の分はいっしょに消す。次の分を払っていたら残す", () => {
  const p = plan("a", "2026-12", 60000, { repeatMonths: 6, doneAt: T0, doneTxId: "t1", nextId: "n1" });
  const next = plan("n1", "2027-06", 60000, { repeatMonths: 6 });
  const r = reopenWithNext(p, [p, next], NOW);
  assert.equal(r[0].doneAt, undefined);
  assert.equal(r[0].nextId, undefined);
  assert.equal(r[1].id, "n1");
  assert.equal(r[1].deletedAt, NOW);
  assert.equal(reopenWithNext(p, [p, { ...next, doneAt: T0 }], NOW).length, 1);
  assert.equal(reopenWithNext(p, [p], NOW).length, 1);
});

test("先の分（見込み）：今の月と予定の月より先だけ。繰り返しなし・払い済み・削除は出さない", () => {
  const list = [
    plan("a", "2026-12", 1000, { repeatMonths: 3 }),
    plan("b", "2026-06", 2000, { repeatMonths: 1 }), // 過ぎた月から数えず、今の月より先だけ
    plan("c", "2026-12", 3000),
    plan("d", "2026-12", 4000, { repeatMonths: 3, doneAt: T0 }),
    plan("e", "2026-12", 5000, { repeatMonths: 3, deletedAt: T0 }),
  ];
  const f = futureOccurrences(list, "2026-10", "2027-04");
  assert.deepEqual(f.filter((x) => x.id.startsWith("a")).map((x) => x.month), ["2027-03"]);
  assert.deepEqual(f.filter((x) => x.id.startsWith("b")).map((x) => x.month), ["2026-11", "2026-12", "2027-01", "2027-02", "2027-03", "2027-04"]);
  assert.equal(f.some((x) => /^[cde]/.test(x.id)), false);
  assert.equal(f.every((x) => x.reserveId === undefined), true);
});

function outlookData(planned: PlannedExpense[]): OutlookData {
  return { ...emptyData(), accounts: [account("a1", { group: "bank", openingBalance: 500000 })], transactions: [tx("first", { date: "2026-07-01", amount: 1000 })], plannedExpenses: planned };
}

test("見通し：繰り返しのある予定出費は、先の区切りにも見込みとして出る", () => {
  const today = "2026-10-26";
  const spans = futurePeriods(today, S, 12);
  const without = buildOutlook(outlookData([plan("a", "2026-11", 10000)]), S, today, 12).columns;
  const withRepeat = buildOutlook(outlookData([plan("a", "2026-11", 10000, { repeatMonths: 3 })]), S, today, 12).columns;
  assert.equal(withRepeat.length, spans.length);
  // 11月は1回、その3か月ごと（2027-02, 05, 08, 11 …）が先の区切りに入る
  const sum = (cols: typeof without) => cols.reduce((a, c) => a + c.planned, 0);
  const lastMonth = spans[spans.length - 1].end.slice(0, 7);
  let extra = 0;
  for (let m = "2027-02"; m <= lastMonth; m = nextMonths(m, 3)) extra += 10000;
  assert.ok(extra >= 30000);
  assert.equal(sum(withRepeat) - sum(without), extra);
  // 先の分には取り置きの結びを引き継がない（取り置き済みは増えない）
  assert.equal(withRepeat.reduce((a, c) => a + c.plannedReserved, 0), 0);
  // 期末の見込みは、先の分だけ低くなる
  assert.ok(withRepeat[withRepeat.length - 1].closing < without[without.length - 1].closing);
});

function nextMonths(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}

test("繰り返しの表示と保存前チェック", () => {
  assert.equal(repeatText({ repeatMonths: 12 }), "毎年");
  assert.equal(repeatText({ repeatMonths: 6 }), "6か月ごと");
  assert.equal(repeatText({}), "");
  const ok = { name: "テスト", month: "2027-03", amount: 1000 };
  assert.equal(validatePlannedDraft(ok), null);
  assert.equal(validatePlannedDraft({ ...ok, repeatMonths: 6 }), null);
  assert.equal(validatePlannedDraft({ ...ok, repeatMonths: null }), null);
  assert.match(validatePlannedDraft({ ...ok, repeatMonths: 0 }) ?? "", /繰り返し/);
  assert.match(validatePlannedDraft({ ...ok, repeatMonths: 40 }) ?? "", /繰り返し/);
});

test("バックアップ：行の入る月・予定出費の繰り返しが書き出して読み込める。古い形（項目なし）もそのまま読める", () => {
  const d = sampleData();
  d.payrolls = [payroll];
  d.plannedExpenses = [plan("a", "2026-12", 1000, { repeatMonths: 6, nextId: "n1" }), plan("b", "2026-12", 2000)];
  const text = JSON.stringify(buildBackup(d, defaultSettings(), "2026-12-01T00:00:00.000Z"));
  const parsed = parseBackup(text);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual((parsed.backup.payrolls[0].lines[1] as Any).months, [4, 10]);
  assert.equal(parsed.backup.plannedExpenses[0].repeatMonths, 6);
  assert.equal(parsed.backup.plannedExpenses[1].repeatMonths, undefined);
  assert.equal(JSON.stringify(buildBackup(parsed.backup, parsed.backup.settings, "2026-12-01T00:00:00.000Z")), text);
  // 壊れた値は読み込まない
  const broken = JSON.parse(text) as Any;
  broken.plannedExpenses[0].repeatMonths = 0;
  assert.equal(validateBackup(broken).ok, false);
  const broken2 = JSON.parse(text) as Any;
  broken2.payrolls[0].lines[1].months = [13];
  assert.equal(validateBackup(broken2).ok, false);
});
