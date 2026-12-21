// 集計タブのロジック（画面から切り離した純粋なロジック）。
// 合計の数え方は明細タブと同じ（periodLogic）：立替・返金の除き方、振替・残高修正は収入・支出に数えない。
import { txEffect } from "./accountLogic.js";
import { calcUsable, currentMonthSpan, daysBetween, paydayPeriodOf, variableSpent } from "./budgetLogic.js";
import type { BudgetData, BudgetSettings, DateSpan } from "./budgetLogic.js";
import { addDays } from "./dateUtils.js";
import { addMonths, countedExpense, countedIncome, inRange, monthKeyOf, monthRange, weekRange } from "./periodLogic.js";
import type { AppliedReturns, DateRange } from "./periodLogic.js";
import { activeTags, txTagIds } from "./tagLogic.js";
import type { Account, BudgetSnapshot, Category, CategoryKind, Id, TagDef, Transaction, WeekStart } from "./types.js";

// ---- 期間（週・月・年・任意） ----

type PaydayBoundary = Pick<BudgetSettings, "payday" | "paydayHolidayShift">;

export type SummaryPeriodKind = "week" | "month" | "year" | "custom";

export interface SummaryPeriod {
  kind: SummaryPeriodKind;
  /** week：その週の初日（設定の週の始まりの曜日）／month：その月の1日／year：その年の1月1日。custom では使わない */
  anchor: string;
  customStart: string;
  customEnd: string;
}

/** 期間の日付の範囲。月・年は暦月・暦年（予算の区切りの設定に関係ない）。任意は開始と終了が逆でも正しい向きにする */
export function summaryRange(p: SummaryPeriod, weekStart: WeekStart = "monday", payday?: PaydayBoundary): DateRange {
  if (p.kind === "week") return weekRange(p.anchor, weekStart);
  if (p.kind === "month") return payday ? paydayPeriodOf(p.anchor, payday) : monthRange(p.anchor.slice(0, 7));
  if (p.kind === "year") {
    const y = p.anchor.slice(0, 4);
    return { start: `${y}-01-01`, end: `${y}-12-31` };
  }
  const a = p.customStart || p.customEnd;
  const b = p.customEnd || p.customStart;
  return a <= b ? { start: a, end: b } : { start: b, end: a };
}

/** 期間を n 期間ずらす（任意は同じ長さずつずらす） */
export function shiftSummaryPeriod(p: SummaryPeriod, n: number, payday?: PaydayBoundary): SummaryPeriod {
  if (p.kind === "month" && payday) {
    let anchor = p.anchor;
    for (let i = 0; i < Math.abs(n); i++) {
      const span = paydayPeriodOf(anchor, payday);
      anchor = n < 0 ? addDays(span.start, -1) : addDays(span.end, 1);
    }
    return { ...p, anchor };
  }
  if (p.kind === "week") return { ...p, anchor: addDays(p.anchor, 7 * n) };
  if (p.kind === "month") return { ...p, anchor: `${addMonths(p.anchor.slice(0, 7), n)}-01` };
  if (p.kind === "year") return { ...p, anchor: `${Number(p.anchor.slice(0, 4)) + n}-01-01` };
  const r = summaryRange(p);
  const days = Math.round((Date.parse(r.end) - Date.parse(r.start)) / 86_400_000) + 1;
  return { ...p, customStart: addDays(r.start, days * n), customEnd: addDays(r.end, days * n) };
}

/** 前の期間と比べるときの、比べる側の範囲（v1.3.0）。月・年だけ（週・任意は差を出さないので null）。
 *  今日を含む期間を見ているときは、前の期間を「同じ日まで」で切る（キロクカレンダーの「今期と同じ経過時間まで」と同じ考え方）：
 *  - 月：今月が 12/1〜12/2 なら前月は 11/1〜11/2。前月に同じ日が無ければ前月の末日まで（3/31に見たら2月は2/28か2/29まで）
 *  - 年：今年が 1/1〜12/2 なら去年も 1/1〜12/2。去年に2/29が無ければ2/28まで
 *  - 給料日区切り（v4.7.0）：今回の初日（休日で前後した実際の給料日）から今日までの日数（今日を含む）で、前の区切りを初日から切る。
 *    前の区切りがその日数より短いときは前の区切りの末日まで（shortDays＝足りない日数。同じ長さに届いただけの日は 0）
 *  今日を含まない期間（過去の月・年・終わった区切り）は、前の期間をまるごと比べる。
 *  今回側は期間の全体のまま（今日より先の日付で保存した明細も入る。表示している合計と差の今回側を一致させるため。v4.7.0で確認） */
export function previousComparisonRange(p: SummaryPeriod, today: string, weekStart: WeekStart = "monday", payday?: PaydayBoundary): { range: DateRange; sameDay: boolean; shortDays?: number } | null {
  if (p.kind !== "month" && p.kind !== "year") return null;
  const prev = summaryRange(shiftSummaryPeriod(p, -1, payday), weekStart, payday);
  if (p.kind === "month" && payday) {
    const current = summaryRange(p, weekStart, payday);
    if (!inRange(today, current)) return { range: prev, sameDay: false };
    const elapsed = daysBetween(current.start, today) + 1;
    const prevDays = daysBetween(prev.start, prev.end) + 1;
    if (elapsed <= prevDays) return { range: { start: prev.start, end: addDays(prev.start, elapsed - 1) }, sameDay: true, shortDays: 0 };
    return { range: prev, sameDay: true, shortDays: elapsed - prevDays };
  }
  if (!inRange(today, summaryRange(p, weekStart))) return { range: prev, sameDay: false };
  const prevLast = prev.end;
  const sameDate = p.kind === "month" ? `${prev.start.slice(0, 8)}${today.slice(8, 10)}` : `${prev.start.slice(0, 5)}${today.slice(5, 10)}`;
  // 前の期間に同じ日が無いとき（31日・2/29）は、その月の末日に寄せる
  const monthEnd = monthRange(sameDate.slice(0, 7)).end;
  const end = sameDate > monthEnd ? monthEnd : sameDate;
  return { range: { start: prev.start, end: end > prevLast ? prevLast : end }, sameDay: true };
}

/** 比べている範囲の一言（例：前月：11/1〜11/2（今月と同じ日まで）／前年：2025年1/1〜12/2（今年と同じ日まで）／
 *  給料日区切り：前の区切り：2/25〜3/6（同じ日数まで）、前の区切りの末日で切ったときは 前の区切り：2/25〜3/24（最後まで・2日短い）） */
export function comparisonRangeLabel(kind: "month" | "year" | "payday", range: DateRange, shortDays = 0): string {
  const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
  if (kind === "payday") return `前の区切り：${md(range.start)}〜${md(range.end)}（${shortDays > 0 ? `最後まで・${shortDays}日短い` : "同じ日数まで"}）`;
  return kind === "month"
    ? `前月：${md(range.start)}〜${md(range.end)}（今月と同じ日まで）`
    : `前年：${Number(range.start.slice(0, 4))}年${md(range.start)}〜${md(range.end)}（今年と同じ日まで）`;
}

/** 期間の種類を切り替えるときの基準の日：今の期間に今日が入っていれば今日、なければ今の期間の初め */
export function switchDay(p: SummaryPeriod, today: string, weekStart: WeekStart = "monday", payday?: PaydayBoundary): string {
  const r = summaryRange(p, weekStart, payday);
  return inRange(today, r) ? today : r.start;
}

/** 期間の切り替え：同じ日を含む週・月・年に合わせる。任意は前の任意の範囲（なければ今月初めから今日） */
export function periodAround(kind: SummaryPeriodKind, day: string, prev?: SummaryPeriod, weekStart: WeekStart = "monday", payday?: PaydayBoundary): SummaryPeriod {
  const custom = { customStart: prev?.customStart ?? monthRange(day.slice(0, 7)).start, customEnd: prev?.customEnd ?? day };
  if (kind === "week") return { kind, anchor: weekRange(day, weekStart).start, ...custom };
  if (kind === "month") return { kind, anchor: payday ? day : `${day.slice(0, 7)}-01`, ...custom };
  if (kind === "year") return { kind, anchor: `${day.slice(0, 4)}-01-01`, ...custom };
  return { kind, anchor: day, ...custom };
}

/** period で終わる推移（最大12本）。年は、明細のある年と、period の年・extraYears（見に行った年）を並べる */
export function summaryTrendRanges(period: SummaryPeriod, txs: readonly Transaction[], weekStart: WeekStart, payday?: PaydayBoundary, extraYears: readonly string[] = []): DateRange[] {
  if (period.kind === "year") {
    const last = period.anchor.slice(0, 4);
    return trendYears(txs, [last, ...extraYears]).filter((year) => year <= last).slice(-12)
      .map((year) => summaryRange({ ...period, anchor: `${year}-01-01` }));
  }
  const end = summaryRange(period, weekStart, payday).end;
  if (!end) return [];
  const base = period.kind === "custom" ? periodAround("month", end) : period;
  const boundary = period.kind === "month" ? payday : undefined;
  return Array.from({ length: 12 }, (_, i) => summaryRange(shiftSummaryPeriod(base, i - 11, boundary), weekStart, boundary));
}

function trendYears(txs: readonly Transaction[], extra: readonly string[]): string[] {
  const years = new Set(extra);
  for (const tx of txs) if (tx.deletedAt === null) years.add(tx.date.slice(0, 4));
  return [...years].sort();
}

export function sameRange(a: DateRange, b: DateRange): boolean {
  return a.start === b.start && a.end === b.end;
}

/** 推移に並べている棒の範囲。選んだ期間とは別に持ち、棒を押しても並びが動かないようにする（v4.8.0） */
export interface TrendWindow {
  /** 右端の期間 */
  end: SummaryPeriod;
  /** 明細が無くても残す年（見に行った年） */
  years: string[];
}

/**
 * 選んだ期間に合わせた棒の並び。並びの中を選んだときは prev をそのまま返し、外へ出たときだけ、見える所までずらす。
 * 最初と、週・月・年を切り替えたときは、今日を含む期間を右端にする。任意の期間は、その期間で終わる並び
 */
export function followTrendWindow(prev: TrendWindow | null, period: SummaryPeriod, today: string, txs: readonly Transaction[], weekStart: WeekStart = "monday", payday?: PaydayBoundary): TrendWindow {
  if (period.kind === "custom") return prev?.end === period ? prev : { end: period, years: [] };
  const base = prev && prev.end.kind === period.kind ? prev : { end: periodAround(period.kind, today, period, weekStart, payday), years: [] };
  const target = summaryRange(period, weekStart, payday);
  const has = (w: TrendWindow) => summaryTrendRanges(w.end, txs, weekStart, payday, w.years).some((r) => r.start === target.start);
  const isNewer = target.start > summaryRange(base.end, weekStart, payday).start;
  if (period.kind === "year") {
    const year = period.anchor.slice(0, 4);
    const kept = base.years.includes(year) ? base : { ...base, years: [...base.years, year] };
    if (isNewer) return { ...kept, end: period };
    if (has(kept)) return kept;
    // 12本より前の年：その年が左端に来るところまで戻す
    const later = trendYears(txs, kept.years).filter((y) => y >= year).slice(0, 12);
    return { ...kept, end: { ...period, anchor: `${later[later.length - 1]}-01-01` } };
  }
  if (has(base)) return base;
  if (isNewer) return { end: period, years: [] };
  const back = { end: shiftSummaryPeriod(period, 11, period.kind === "month" ? payday : undefined), years: [] };
  return has(back) ? back : { end: period, years: [] };
}

/** 集計の＋で使う日付。1日だけの期間はその日、今日を含む期間は今日。過去だけ・未来だけの期間は null（日付を選んでもらう） */
export function summaryEntryDate(range: DateRange, today: string): string | null {
  if (!range.start || !range.end) return today;
  if (range.start === range.end) return range.start;
  return inRange(today, range) ? today : null;
}

export function perEntryStats(amounts: readonly number[]): { average: number; median: number } | null {
  if (amounts.length < 3) return null;
  const sorted = [...amounts].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return {
    average: Math.round(amounts.reduce((sum, amount) => sum + amount, 0) / amounts.length),
    median: Math.round((sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2),
  };
}

// ---- 分類別 ----

export const PALETTE = ["#5a5fb0", "#c2570c", "#2f8f6b", "#b3487a", "#2f7fb0", "#a8861e", "#7a4fb0", "#4c8f2f"] as const;
export const OTHER_COLOR = "#9aa5ab";

/** 分類ごとに一貫した色：大分類の並び順（kind ごと）で決める */
export function categoryColors(categories: readonly Category[], kind: CategoryKind): Map<Id, string> {
  const parents = categories
    .filter((c) => c.kind === kind && c.parentId === null)
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
  const map = new Map<Id, string>();
  parents.forEach((c, i) => map.set(c.id, PALETTE[i % PALETTE.length]));
  return map;
}

export interface CategoryRow {
  id: Id | null; // null＝分類なし／その他
  name: string;
  amount: number;
  ratio: number; // 0〜1
  color: string;
  children?: CategoryRow[];
}

export interface CategoryBreakdown {
  total: number;
  rows: CategoryRow[];
}

function amountOf(t: Transaction, kind: CategoryKind, applied?: AppliedReturns): number {
  return kind === "expense" ? countedExpense(t) : countedIncome(t, applied);
}

/** 期間の分類別の合計（大分類→小分類）。大きい順 */
export function categoryBreakdown(txs: readonly Transaction[], categories: readonly Category[], kind: CategoryKind, range: DateRange, applied?: AppliedReturns): CategoryBreakdown {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const colors = categoryColors(categories, kind);
  const parentTotals = new Map<string, number>();
  const childTotals = new Map<string, Map<string, number>>();
  let total = 0;
  for (const t of txs) {
    if (t.deletedAt !== null || t.type !== kind || !inRange(t.date, range)) continue;
    const a = amountOf(t, kind, applied);
    if (a <= 0) continue;
    const leaf = t.categoryId ? byId.get(t.categoryId) : undefined;
    const parentId = leaf ? (leaf.parentId ?? leaf.id) : "";
    const leafId = leaf ? leaf.id : "";
    total += a;
    parentTotals.set(parentId, (parentTotals.get(parentId) ?? 0) + a);
    let m = childTotals.get(parentId);
    if (!m) childTotals.set(parentId, (m = new Map()));
    m.set(leafId, (m.get(leafId) ?? 0) + a);
  }
  const rows: CategoryRow[] = [...parentTotals.entries()]
    .map(([pid, amount]) => {
      const parent = pid === "" ? undefined : byId.get(pid);
      const children = [...(childTotals.get(pid) ?? new Map<string, number>()).entries()]
        .map(
          ([cid, ca]): CategoryRow => ({
            id: cid === "" ? null : cid,
            name: cid === "" ? "分類なし" : (byId.get(cid)?.name ?? "分類不明"),
            amount: ca,
            ratio: amount > 0 ? ca / amount : 0,
            color: colors.get(pid) ?? OTHER_COLOR,
          }),
        )
        .sort((a, b) => b.amount - a.amount);
      return {
        id: pid === "" ? null : pid,
        name: pid === "" ? "分類なし" : (parent?.name ?? "分類不明"),
        amount,
        ratio: total > 0 ? amount / total : 0,
        color: colors.get(pid) ?? OTHER_COLOR,
        children,
      };
    })
    .sort((a, b) => b.amount - a.amount);
  return { total, rows };
}

/** 円グラフの切り分け：上位 max 個＋その他。割合は全体に対して */
export function pieSlices(rows: readonly CategoryRow[], max = 8): CategoryRow[] {
  if (rows.length <= max) return [...rows];
  const top = rows.slice(0, max);
  const rest = rows.slice(max);
  const amount = rest.reduce((s, r) => s + r.amount, 0);
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return [...top, { id: null, name: "その他", amount, ratio: total > 0 ? amount / total : 0, color: OTHER_COLOR }];
}

/** 小分類の円グラフ用：順に色を変える（同じ大分類の中なので、大分類の色ではなく順番の色） */
export function childPalette(rows: readonly CategoryRow[]): CategoryRow[] {
  return rows.map((r, i) => ({ ...r, color: PALETTE[i % PALETTE.length] }));
}

// ---- 月ごとの推移 ----

/** 終わりの月を含む直近 n か月（古い順） */
export function lastMonths(endMonth: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => addMonths(endMonth, i - (n - 1)));
}

export interface MonthValue {
  month: string;
  amount: number;
}

/** 分類（大分類か小分類）に入る明細か。categoryId が null なら「分類なし」 */
function inCategory(t: Transaction, categoryId: Id | null, categories: readonly Category[]): boolean {
  if (categoryId === null) return t.categoryId === undefined || !categories.some((c) => c.id === t.categoryId);
  if (t.categoryId === undefined) return false;
  if (t.categoryId === categoryId) return true;
  const leaf = categories.find((c) => c.id === t.categoryId);
  return !!leaf && leaf.parentId === categoryId;
}

/** ある分類（大分類か小分類）の、直近 n か月の合計。期間に関係ない */
export function categoryTrend(
  txs: readonly Transaction[],
  categories: readonly Category[],
  categoryId: Id | null,
  kind: CategoryKind,
  endMonth: string,
  n = 12,
  applied?: AppliedReturns,
): MonthValue[] {
  const months = lastMonths(endMonth, n);
  const sums = new Map(months.map((m) => [m, 0]));
  const parentOf = new Map(categories.map((c) => [c.id, c.parentId]));
  for (const t of txs) {
    if (t.deletedAt !== null || t.type !== kind) continue;
    const m = monthKeyOf(t.date);
    if (!sums.has(m)) continue;
    let match: boolean;
    if (categoryId === null) match = t.categoryId === undefined || !parentOf.has(t.categoryId);
    else match = t.categoryId !== undefined && (t.categoryId === categoryId || parentOf.get(t.categoryId) === categoryId);
    if (!match) continue;
    const a = amountOf(t, kind, applied);
    if (a > 0) sums.set(m, (sums.get(m) ?? 0) + a);
  }
  return months.map((month) => ({ month, amount: sums.get(month) ?? 0 }));
}

/** ある分類の、期間内の明細 */
export function categoryTransactions(txs: readonly Transaction[], categories: readonly Category[], categoryId: Id | null, kind: CategoryKind, range: DateRange): Transaction[] {
  return txs.filter((t) => t.deletedAt === null && t.type === kind && inRange(t.date, range) && inCategory(t, categoryId, categories));
}

// ---- お金の種類とタグ ----

/**
 * v3.0.0：集計は2段。上「お金の種類」（変動費／固定費／控除。分類と給料明細で決める）、下「タグ」（自分で作るタグごと＋タグなし）。
 * タグは支出に付ける（固定費にも付けられる）。控除（給料明細）にはタグを付けない。
 * 古い明細の tag は tagLogic.txTagIds で読み替える（satisfied→満足、regret→見直し、daily→タグなし）。
 */
export type MoneyKind = "variable" | "fixed" | "deduction";
export const MONEY_KIND_KEYS: readonly MoneyKind[] = ["variable", "fixed", "deduction"];
export const MONEY_KIND_LABELS: Record<MoneyKind, string> = { variable: "変動費", fixed: "固定費", deduction: "控除" };
export const NO_TAG_LABEL = "タグなし";

/** 集計で押して開くもの：お金の種類か、タグ（id が null ならタグなし） */
export type SpendFocus = { kind: "money"; key: MoneyKind } | { kind: "tag"; id: Id | null };

/** 支出1件のお金の種類：給料明細の控除→控除、固定費の分類→固定費、それ以外→変動費 */
export function moneyKindOf(t: Transaction, fixed: ReadonlySet<Id>): MoneyKind {
  if (t.payrollId) return "deduction";
  if (t.categoryId && fixed.has(t.categoryId)) return "fixed";
  return "variable";
}

/** その支出が、押したお金の種類・タグに入るか（activeIds は使えるタグのid。消したタグは無いものとして数える） */
export function inFocus(t: Transaction, fixed: ReadonlySet<Id>, focus: SpendFocus, activeIds: ReadonlySet<Id>): boolean {
  const kind = moneyKindOf(t, fixed);
  if (focus.kind === "money") return kind === focus.key;
  if (kind === "deduction") return false;
  const ids = txTagIds(t).filter((id) => activeIds.has(id));
  return focus.id === null ? ids.length === 0 : ids.includes(focus.id);
}

/** 押した先の画面の題 */
export function focusLabel(focus: SpendFocus, tags: readonly TagDef[]): string {
  if (focus.kind === "money") return MONEY_KIND_LABELS[focus.key];
  if (focus.id === null) return NO_TAG_LABEL;
  return tags.find((d) => d.id === focus.id)?.name ?? "タグ";
}

/** 前の期間との差（今 − 前）。比べる期間に記録があるかは hasKindRecords で先に確かめる */
export function categoryDifference(current: number, previous: number): number {
  return current - previous;
}

/**
 * 比べる期間に、その種類（支出／収入）の明細が1件でもあるか。
 * 1件も無い期間は「0円だった」のではなく「記録が無い」ので、差を出さない（2026-11-23 本人「出さない」）。
 */
export function hasKindRecords(txs: readonly Transaction[], kind: CategoryKind, range: DateRange): boolean {
  return txs.some((t) => t.deletedAt === null && t.type === kind && inRange(t.date, range));
}

/** 比べる期間の分類別。記録が無ければ null（差を出さない） */
export function comparableBreakdown(txs: readonly Transaction[], categories: readonly Category[], kind: CategoryKind, range: DateRange, applied?: AppliedReturns): CategoryBreakdown | null {
  return hasKindRecords(txs, kind, range) ? categoryBreakdown(txs, categories, kind, range, applied) : null;
}

/** 収入がない月は割合を計算できない。 */
export function savingsRate(income: number, expense: number): number | null {
  return income === 0 ? null : (income - expense) / income;
}

export interface PaydayUsableBar {
  start: string;
  end: string;
  date: string;
  usable: number;
  current: boolean;
}

/** 給料日の区切りごとの締め時点の使える額。進行中の区切りは今日時点。 */
export function paydayUsableTrend(data: BudgetData, settings: BudgetSettings, today: string, count = 12, endDay = today): PaydayUsableBar[] {
  const bars: PaydayUsableBar[] = [];
  let period = paydayPeriodOf(endDay, settings);
  for (let i = 0; i < count; i++) {
    const current = inRange(today, period);
    const date = current ? today : period.end;
    bars.push({ ...period, date, usable: calcUsable(data, settings, date).usable, current });
    period = paydayPeriodOf(addDays(period.start, -1), settings);
  }
  return bars.reverse();
}

export interface MoneyKindRow {
  key: MoneyKind;
  amount: number;
  /** 支出の合計に対する割合 */
  ratio: number;
}

/** 期間の支出のお金の種類別（立替分を除く）。上の段。3つの合計が支出の合計（100%） */
export function moneyKindBreakdown(txs: readonly Transaction[], range: DateRange, fixed: ReadonlySet<Id>): { total: number; rows: MoneyKindRow[] } {
  const sums: Record<MoneyKind, number> = { variable: 0, fixed: 0, deduction: 0 };
  for (const t of txs) {
    if (t.deletedAt !== null || t.type !== "expense" || !inRange(t.date, range)) continue;
    sums[moneyKindOf(t, fixed)] += countedExpense(t);
  }
  const total = sums.variable + sums.fixed + sums.deduction;
  return { total, rows: MONEY_KIND_KEYS.map((key) => ({ key, amount: sums[key], ratio: total > 0 ? sums[key] / total : 0 })) };
}

export interface TagSpendRow {
  /** null はタグなし */
  id: Id | null;
  name: string;
  /** グラフの色の番号（タグなしは null） */
  colorIndex: number | null;
  count: number;
  amount: number;
  /** base に対する割合。1つの明細に複数のタグがあると、合計は100%をこえる */
  ratio: number;
}

export interface TagSpendBreakdown {
  /** 割合のもと：控除を除いた支出（within を渡したらその種類だけ） */
  base: number;
  /** 金額の大きい順（同じなら並び順、タグなしは最後）。金額0のタグも含む */
  rows: TagSpendRow[];
  /** 2つ以上のタグが付いた明細があるか（あれば合計が100%をこえる） */
  overlap: boolean;
}

/**
 * 期間の支出のタグ別（v3.0.0）。下の段と、お金の種類を押した先の「タグ」。
 * 1つの明細に複数のタグがあれば、それぞれのタグに全額を数える。控除にはタグを付けないので数えない。
 */
export function tagSpendBreakdown(
  txs: readonly Transaction[],
  range: DateRange,
  fixed: ReadonlySet<Id>,
  tags: readonly TagDef[],
  within?: MoneyKind,
): TagSpendBreakdown {
  const active = activeTags(tags);
  const activeIds = new Set(active.map((d) => d.id));
  const sums = new Map<Id | null, { count: number; amount: number }>([[null, { count: 0, amount: 0 }], ...active.map((d) => [d.id, { count: 0, amount: 0 }] as const)]);
  let base = 0;
  let overlap = false;
  for (const t of txs) {
    if (t.deletedAt !== null || t.type !== "expense" || !inRange(t.date, range)) continue;
    const k = moneyKindOf(t, fixed);
    if (k === "deduction" || (within !== undefined && k !== within)) continue;
    const a = countedExpense(t);
    if (a <= 0) continue;
    base += a;
    const ids = txTagIds(t).filter((id) => activeIds.has(id));
    if (ids.length >= 2) overlap = true;
    for (const id of ids.length > 0 ? ids : [null]) {
      const s = sums.get(id)!;
      s.count += 1;
      s.amount += a;
    }
  }
  const order = new Map(active.map((d, i) => [d.id, i]));
  const rows: TagSpendRow[] = [...sums.entries()].map(([id, s]) => {
    const d = id === null ? undefined : active.find((x) => x.id === id);
    return { id, name: d?.name ?? NO_TAG_LABEL, colorIndex: d?.colorIndex ?? null, count: s.count, amount: s.amount, ratio: base > 0 ? s.amount / base : 0 };
  });
  rows.sort((a, b) => b.amount - a.amount || (a.id === null ? 1 : 0) - (b.id === null ? 1 : 0) || (order.get(a.id ?? "") ?? 0) - (order.get(b.id ?? "") ?? 0));
  return { base, rows, overlap };
}

export interface TagCategoryRow {
  id: Id | null;
  name: string;
  count: number;
  amount: number;
  /** 1回あたりの平均・中央値（3回以上のときだけ。v3.9.0） */
  stats: { average: number; median: number } | null;
}

export interface TagDetail {
  count: number;
  total: number;
  categories: TagCategoryRow[];
  transactions: Transaction[];
}

/** 押したお金の種類・タグの件数・親分類別・明細。合計と並びは集計と同じ countedExpense を使う */
export function focusDetail(
  txs: readonly Transaction[],
  categories: readonly Category[],
  focus: SpendFocus,
  range: DateRange,
  fixed: ReadonlySet<Id>,
  tags: readonly TagDef[],
): TagDetail {
  const activeIds = new Set(activeTags(tags).map((d) => d.id));
  const byId = new Map(categories.map((category) => [category.id, category]));
  const transactions = txs
    .filter((transaction) => transaction.deletedAt === null && transaction.type === "expense" && inFocus(transaction, fixed, focus, activeIds) && inRange(transaction.date, range) && countedExpense(transaction) > 0)
    .sort((a, b) => countedExpense(b) - countedExpense(a) || b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  const groups = new Map<string, { count: number; amount: number; amounts: number[] }>();
  for (const transaction of transactions) {
    const category = transaction.categoryId ? byId.get(transaction.categoryId) : undefined;
    const parentId = category ? (category.parentId ?? category.id) : "";
    const current = groups.get(parentId) ?? { count: 0, amount: 0, amounts: [] };
    current.count += 1;
    current.amount += countedExpense(transaction);
    current.amounts.push(countedExpense(transaction));
    groups.set(parentId, current);
  }
  const categoryRows = [...groups.entries()]
    .map(([id, value]) => ({
      id: id || null,
      name: id ? (byId.get(id)?.name ?? "分類不明") : "分類なし",
      count: value.count,
      amount: value.amount,
      stats: perEntryStats(value.amounts),
    }))
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, "ja"));
  return {
    count: transactions.length,
    total: transactions.reduce((sum, transaction) => sum + countedExpense(transaction), 0),
    categories: categoryRows,
    transactions,
  };
}

export interface MoneyKindMonth {
  month: string;
  values: Record<MoneyKind, number>;
}

/** 直近 n か月のお金の種類別の推移（積み上げ棒用）。v3.0.0：タグの推移は、タグを押した先で1つずつ見る */
export function moneyKindTrend(txs: readonly Transaction[], endMonth: string, fixed: ReadonlySet<Id>, n = 12): MoneyKindMonth[] {
  const months = lastMonths(endMonth, n);
  const map = new Map<string, Record<MoneyKind, number>>(months.map((m) => [m, { variable: 0, fixed: 0, deduction: 0 }]));
  for (const t of txs) {
    if (t.deletedAt !== null || t.type !== "expense") continue;
    const v = map.get(monthKeyOf(t.date));
    if (v) v[moneyKindOf(t, fixed)] += countedExpense(t);
  }
  return months.map((month) => ({ month, values: map.get(month)! }));
}

/** 直近 n か月の、1つのタグ（null はタグなし）の金額。タグを押した先の棒グラフ */
export function tagMonthTrend(txs: readonly Transaction[], endMonth: string, fixed: ReadonlySet<Id>, tagId: Id | null, tags: readonly TagDef[], n = 12): Array<{ month: string; amount: number }> {
  const months = lastMonths(endMonth, n);
  const activeIds = new Set(activeTags(tags).map((d) => d.id));
  const focus: SpendFocus = { kind: "tag", id: tagId };
  const sums = new Map<string, number>(months.map((m) => [m, 0]));
  for (const t of txs) {
    if (t.deletedAt !== null || t.type !== "expense") continue;
    const m = monthKeyOf(t.date);
    if (!sums.has(m) || !inFocus(t, fixed, focus, activeIds)) continue;
    sums.set(m, sums.get(m)! + countedExpense(t));
  }
  return months.map((month) => ({ month, amount: sums.get(month)! }));
}

// ---- 月ごとの収入と支出 ----

export interface IncomeExpenseMonth {
  month: string;
  income: number;
  expense: number;
  diff: number;
}

export function incomeExpenseTrend(txs: readonly Transaction[], endMonth: string, n = 12, applied?: AppliedReturns): IncomeExpenseMonth[] {
  const months = lastMonths(endMonth, n);
  const map = new Map<string, IncomeExpenseMonth>(months.map((m) => [m, { month: m, income: 0, expense: 0, diff: 0 }]));
  for (const t of txs) {
    if (t.deletedAt !== null) continue;
    const row = map.get(monthKeyOf(t.date));
    if (!row) continue;
    if (t.type === "income") row.income += countedIncome(t, applied);
    else if (t.type === "expense") row.expense += countedExpense(t);
  }
  return months.map((m) => {
    const r = map.get(m)!;
    return { ...r, diff: r.income - r.expense };
  });
}

// ---- 予算と実績 ----

export interface BudgetBar {
  label: string;
  start: string;
  end: string;
  /** 予算の記録の期間が、その週・月（区切り）と違うとき true（週の始まりや給料日を変えた前後など） */
  irregular?: boolean;
  /** 予算（決めていない期間は null＝実績だけ） */
  budget: number | null;
  spent: number;
}

/**
 * 直近 n 週の予算と実績（今日を含む週まで）。使った額は変動費（ホームと同じ数え方）。
 * 週は設定の週の始まりで数える。予算の記録は、その週の初日から6日以内に始まるものを使う
 * （週の始まりを切り替えた前後は、記録の期間が7日と違うことがあるため。期間は記録のものをそのまま使う）
 */
export function weekBudgetBars(snapshots: readonly BudgetSnapshot[], txs: readonly Transaction[], today: string, spendByTx: ReadonlyMap<Id, number>, fixed: ReadonlySet<Id>, n = 12, weekStart: WeekStart = "monday"): BudgetBar[] {
  const active = txs.filter((t) => t.deletedAt === null);
  const lastFirst = weekRange(today, weekStart).start;
  const weekSnaps = snapshots.filter((s) => s.deletedAt === null && s.period === "week").sort((a, b) => a.start.localeCompare(b.start) || a.createdAt.localeCompare(b.createdAt));
  return Array.from({ length: n }, (_, i) => {
    const start = addDays(lastFirst, 7 * (i - (n - 1)));
    const lastDay = addDays(start, 6);
    const snap = weekSnaps.find((s) => s.start >= start && s.start <= lastDay);
    const span: DateSpan = snap ? { start: snap.start, end: snap.end } : { start, end: addDays(start, 6) };
    const [, m, d] = start.split("-").map(Number);
    return { label: `${m}/${d}`, start: span.start, end: span.end, ...(span.start !== start || span.end !== lastDay ? { irregular: true } : {}), budget: snap ? snap.amount : null, spent: variableSpent(active, span, spendByTx, fixed) };
  });
}

/**
 * 直近 n 区切りの月の予算と実績。予算の記録（BudgetSnapshot）の区切りを使い、
 * 記録が1件もなければ暦月で実績だけを出す。
 */
export function monthBudgetBars(snapshots: readonly BudgetSnapshot[], txs: readonly Transaction[], today: string, spendByTx: ReadonlyMap<Id, number>, fixed: ReadonlySet<Id>, n = 12, settings?: BudgetSettings): BudgetBar[] {
  const active = txs.filter((t) => t.deletedAt === null);
  if (settings) {
    const byStart = new Map(snapshots.filter((s) => s.deletedAt === null && s.period === "month").map((s) => [s.start, s]));
    const bars: BudgetBar[] = [];
    let span = currentMonthSpan(settings, today);
    for (let i = 0; i < n; i++) {
      const snap = byStart.get(span.start);
      const period = snap ? { start: snap.start, end: snap.end } : span;
      const [, month, day] = period.start.split("-").map(Number);
      bars.push({
        label: settings.budgetMonthBoundary === "payday" ? `${month}/${day}` : `${month}月`,
        ...period,
        ...(period.end !== span.end ? { irregular: true } : {}),
        budget: snap?.amount ?? null,
        spent: variableSpent(active, period, spendByTx, fixed),
      });
      span = currentMonthSpan(settings, addDays(span.start, -1));
    }
    return bars.reverse();
  }
  const snaps = snapshots
    .filter((s) => s.deletedAt === null && s.period === "month" && s.start <= today)
    .sort((a, b) => (a.start < b.start ? -1 : 1))
    .slice(-n);
  if (snaps.length > 0) {
    return snaps.map((s) => ({
      label: `${Number(s.start.slice(5, 7))}月`,
      start: s.start,
      end: s.end,
      budget: s.amount,
      spent: variableSpent(active, { start: s.start, end: s.end }, spendByTx, fixed),
    }));
  }
  return lastMonths(monthKeyOf(today), n).map((m) => {
    const r = monthRange(m);
    return { label: `${Number(m.slice(5, 7))}月`, start: r.start, end: r.end, budget: null, spent: variableSpent(active, r, spendByTx, fixed) };
  });
}

// ---- 資産の残高の推移 ----

export interface AssetTrend {
  months: string[];
  /** 使える資産の合計（月末残高） */
  usable: number[];
  accounts: Array<{ id: Id; name: string; values: number[] }>;
}

/** 直近 n か月の月末残高。使える資産の合計と、資産ごと。月末より後の明細は入れない */
export function assetTrend(accounts: readonly Account[], txs: readonly Transaction[], endMonth: string, n = 12): AssetTrend {
  const months = lastMonths(endMonth, n);
  return { months, ...assetTrendAt(accounts, txs, months.map((month) => monthRange(month).end)) };
}

/** 各期間の末日時点の残高。期間の間の明細も次の残高に反映する。 */
export function assetTrendAt(accounts: readonly Account[], txs: readonly Transaction[], endDates: readonly string[]): Omit<AssetTrend, "months"> {
  const live = accounts.filter((a) => a.deletedAt === null);
  const balances = new Map(live.map((a) => [a.id, a.openingBalance]));
  const result = live.map((a) => ({ id: a.id, name: a.name, values: [] as number[] }));
  const ordered = txs.filter((t) => t.deletedAt === null).sort((a, b) => a.date.localeCompare(b.date));
  let cursor = 0;
  const usable = endDates.map((end) => {
    while (cursor < ordered.length && ordered[cursor].date <= end) {
      const tx = ordered[cursor++];
      for (const id of new Set([tx.accountId, tx.toAccountId])) {
        if (id !== undefined && balances.has(id)) balances.set(id, balances.get(id)! + txEffect(id, tx));
      }
    }
    result.forEach((account) => account.values.push(balances.get(account.id)!));
    return live.reduce((sum, account) => sum + (account.includeInUsable ? balances.get(account.id)! : 0), 0);
  });
  return { usable, accounts: result };
}

// ---- 残高修正 ----

export interface AdjustmentStats {
  count: number;
  up: number; // 増えた合計
  down: number; // 減った合計（正の数）
  byAccount: Array<{ id: Id; name: string; count: number }>;
}

/** 期間内の残高修正の回数と金額、資産ごとの回数（漏れやすい資産に気づくため） */
export function adjustmentStats(txs: readonly Transaction[], accounts: readonly Account[], range: DateRange): AdjustmentStats {
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  const counts = new Map<Id, number>();
  let count = 0;
  let up = 0;
  let down = 0;
  for (const t of txs) {
    if (t.deletedAt !== null || t.type !== "adjustment" || !inRange(t.date, range)) continue;
    count++;
    if (t.amount > 0) up += t.amount;
    else down += -t.amount;
    counts.set(t.accountId, (counts.get(t.accountId) ?? 0) + 1);
  }
  const byAccount = [...counts.entries()]
    .map(([id, c]) => ({ id, name: names.get(id) ?? "資産不明", count: c }))
    .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
  return { count, up, down, byAccount };
}
