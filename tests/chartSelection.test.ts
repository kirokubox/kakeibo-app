import assert from "node:assert/strict";
import test from "node:test";
import { selectedBar } from "../src/chartSelection.js";
import type { LocalPick } from "../src/chartSelection.js";
import { followTrendWindow, monthBudgetBars, periodAround, sameRange, shiftSummaryPeriod, summaryRange, summaryTrendRanges, weekBudgetBars } from "../src/summaryLogic.js";
import type { SummaryPeriod, SummaryPeriodKind } from "../src/summaryLogic.js";
import type { BudgetSnapshot, WeekStart } from "../src/types.js";
import { defaultSettings } from "../src/constants.js";
import { T0, tx } from "./fixtures.js";

const TODAY = "2026-12-22";
const NONE: ReadonlySet<string> = new Set();
const blank = { anchor: TODAY, customStart: "", customEnd: "" };
const at = (kind: SummaryPeriodKind, day: string, weekStart: WeekStart = "monday") => periodAround(kind, day, { ...blank, kind } as SummaryPeriod, weekStart);
const snap = (period: "week" | "month", start: string, end: string, amount: number): BudgetSnapshot => ({ id: start, createdAt: T0, updatedAt: T0, deletedAt: null, period, start, end, amount, basis: {} });
/** 画面と同じ手順で、集計の期間から予算の棒と選択を出す */
function budget(period: SummaryPeriod, snaps: BudgetSnapshot[], local: LocalPick | null = null, weekStart: WeekStart = "monday") {
  const window = followTrendWindow(null, period, TODAY, [], weekStart);
  const ranges = summaryTrendRanges(window.end, [], weekStart, undefined, window.years);
  const endDay = ranges[ranges.length - 1].end;
  const bars = period.kind === "week"
    ? weekBudgetBars(snaps, [], endDay, new Map(), NONE, 12, weekStart)
    : monthBudgetBars(snaps, [], endDay, new Map(), NONE, 12, { ...defaultSettings(), weekStart });
  const range = summaryRange(period, weekStart);
  const link = { selected: bars.findIndex((b) => sameRange(b, range)), scope: `${range.start}:${range.end}` };
  const index = selectedBar(bars.length, link, local);
  return { bars, index, bar: index < 0 ? null : bars[index], scope: link.scope };
}

test("予算の期間が集計の週と違うときは、別の週を選択中にしない（週の始まりを変えた前後）", () => {
  const snaps = [snap("week", "2026-12-01", "2026-12-07", 7777), snap("week", "2026-12-21", "2026-12-27", 9999)];
  const off = budget(at("week", "2026-12-01"), snaps);
  assert.equal(off.bar, null);
  // その棒を押すと、記録の実際の期間（12/1〜12/7）の棒が選ばれる
  const i = off.bars.findIndex((b) => b.start === "2026-12-01");
  assert.equal(off.bars[i].irregular, true);
  assert.equal(budget(at("week", "2026-12-01"), snaps, { index: i, scope: off.scope }).bar?.budget, 7777);
  // 日曜始まりに変えたあと
  assert.equal(budget(at("week", "2026-12-22", "sunday"), snaps, null, "sunday").bar, null);
});

test("終了日だけ違う月の予算も、選択中にしない", () => {
  const month = budget(at("month", TODAY), [snap("month", "2026-12-01", "2026-12-24", 44444)]);
  assert.equal(month.bar, null);
  assert.equal(month.bars[11].irregular, true);
  const same = budget(at("month", TODAY), [snap("month", "2026-12-01", "2026-12-31", 44444)]);
  assert.equal(same.bar?.budget, 44444);
  assert.equal(same.bar?.irregular, undefined);
});

test("棒だけの選択は、集計の期間が変わったら捨てる（一致なし→一致なし、一致なし→通常の期間）", () => {
  const snaps = [snap("week", "2026-12-01", "2026-12-07", 7777), snap("week", "2026-12-08", "2026-12-14", 8888)];
  const first = budget(at("week", "2026-12-01"), snaps);
  const picked = { index: 8, scope: first.scope };
  assert.equal(budget(at("week", "2026-12-01"), snaps, picked).index, 8);
  assert.equal(budget(at("week", "2026-12-08"), snaps, picked).index, -1);
  assert.equal(budget(at("week", "2026-12-14"), snaps, picked).bar?.start, "2026-12-14");
});

test("連動しないグラフは右端から始まり、押した棒を選ぶ", () => {
  assert.equal(selectedBar(12, undefined, null), 11);
  assert.equal(selectedBar(12, undefined, { index: 3, scope: "" }), 3);
  assert.equal(selectedBar(2, undefined, { index: 3, scope: "" }), -1);
});

test("週・月・年を切り替えても、給料日が休日で動いても、選んだ期間は並びの中にある", () => {
  const txs = [tx("old", { date: "2020-01-05" }), tx("new", { date: "2026-12-01" })];
  for (const shift of ["before", "after", "none"] as const) for (const payday of [1, 25, 31]) {
    const boundary = { payday, paydayHolidayShift: shift };
    let window = null as ReturnType<typeof followTrendWindow> | null;
    for (const kind of ["month", "week", "year", "month"] as const) {
      const p = kind === "month" ? boundary : undefined;
      let period = periodAround(kind, TODAY, { ...blank, kind } as SummaryPeriod, "monday", p);
      for (const step of [0, -1, -13, 5, 14]) {
        period = shiftSummaryPeriod(period, step, p);
        window = followTrendWindow(window, period, TODAY, txs, "monday", p);
        const target = summaryRange(period, "monday", p);
        assert.ok(summaryTrendRanges(window.end, txs, "monday", p, window.years).some((r) => sameRange(r, target)), `${shift} ${payday} ${kind} ${target.start}`);
      }
    }
  }
});
