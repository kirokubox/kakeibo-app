// 見通しの表のロジック（画面から切り離した純粋なロジック）。
// v4.2.0 で作り直し：見通しは「この先、使える資産は足りるか」だけを見る。
// 区切り（設定の月の始まり）ごとに、期首（使える資産）＋収入 − 固定費 − 変動費 − 特別費 ＝ 期末。期末が生活防衛資金を下回る区切りに注意の印。
// v4.5.0 の見込み・立替：60_改善の回/2026-12-14_主要5アプリ総合レビューと見通しの改善/03_実装依頼書_おかね感覚の見通し.md
// 期首・期末の基本式：05_開発・Webアプリ/60_改善の回/2026-12-10_おかね感覚とキロクカレンダーの改善/01_依頼書_おかね感覚.md「v4.2.0」
import { occurrencesBetween, scheduledDates } from "./recurrence.js";
import { computeAllocation } from "./reimburseLogic.js";
import { computeBalancesUntil, summarizeAccounts } from "./accountLogic.js";
import { addDays } from "./dateUtils.js";
import { daysBetween, expectedTemplate, inflowOf, lastRecurringAmounts, nextPeriodStartAfter, outflowOf, periodStartOnOrBefore, recurringFlows, usableAccountIds } from "./budgetLogic.js";
import { fixedCategoryIds, isPayrollDeduction } from "./categoryLogic.js";
import type { BudgetSettings, CommittedItem, DateSpan } from "./budgetLogic.js";
import { futureOccurrences, openPlannedIncomes, sortPlanned } from "./plannedLogic.js";
import { spendByTx, totalReserveBalance } from "./reserveLogic.js";
import { countedExpense } from "./periodLogic.js";
import { weekStartOf } from "./periodLogic.js";
import { recurringOccurrencesBetween } from "./scheduleLogic.js";
import type { CardStatement, DataSet, Id, PlannedExpense, PlannedIncome, Transaction, WeekStart } from "./types.js";
import { payrollIncomeBetween } from "./scheduleLogic.js";
export { payrollIncomeBetween };

export type OutlookData = Pick<DataSet, "accounts" | "categories" | "transactions" | "recurrings" | "reserves" | "reserveMoves" | "plannedExpenses" | "payrolls"> & {
  /** 予定収入（省略は無し） */
  plannedIncomes?: PlannedIncome[];
  /** カードの請求（v4.2.0 から見通しでは使わない。型の互換のために残す） */
  cardStatements?: CardStatement[];
};

/** 見通しの長さ（給料日ごとの区切りの数）。3か月・6か月・1年 */
export type OutlookMonths = 3 | 6 | 12;
export const OUTLOOK_LENGTHS: readonly OutlookMonths[] = [3, 6, 12];

/** 見出し：10/23〜11/24 */
export function periodLabel(start: string, end: string): string {
  const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return `${md(start)}〜${md(end)}`;
}

/** 今の区切りから count 個の区切り（月の始まりの設定で。v4.1.0） */
export function futurePeriods(today: string, s: BudgetSettings, count: number): DateSpan[] {
  const out: DateSpan[] = [];
  let start = periodStartOnOrBefore(today, s);
  for (let i = 0; i < count; i++) {
    const next = nextPeriodStartAfter(start, s);
    out.push({ start, end: addDays(next, -1) });
    start = next;
  }
  return out;
}

/** 終わった区切りを新しいほうから count 個（今の区切りの前から） */
export function pastPeriods(today: string, s: BudgetSettings, count: number): DateSpan[] {
  const out: DateSpan[] = [];
  let end = addDays(periodStartOnOrBefore(today, s), -1);
  for (let i = 0; i < count; i++) {
    const start = periodStartOnOrBefore(end, s);
    out.push({ start, end });
    end = addDays(start, -1);
  }
  return out;
}

/** 先の日付の明細（今日より後）のうち、from〜to の使える資産から出る額・入る額 */
export function futureTxFlows(
  futureTxs: readonly Transaction[],
  usable: ReadonlySet<string>,
  from: string,
  to: string,
): { out: CommittedItem[]; in: CommittedItem[] } {
  const result = { out: [] as CommittedItem[], in: [] as CommittedItem[] };
  for (const t of futureTxs) {
    if (t.date < from || t.date > to) continue;
    const label = t.content || "（内容なし）";
    const out = outflowOf(t, usable);
    if (out > 0) result.out.push({ kind: "future", date: t.date, label, amount: out });
    const inflow = inflowOf(t, usable);
    if (inflow > 0) result.in.push({ kind: "future", date: t.date, label, amount: inflow });
  }
  return result;
}


// ---- 変動費は完了週、固定費は完了した月の区切りで見積もる ----

/** 見込みに使う週の数 */
export const ESTIMATE_WEEKS = 8;

/** 数の中央値（空なら 0） */
export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

/**
 * 直近の終わった週（今週より前）を新しいほうから最大8週。明細が始まった日より前の週・途中から始まった週は数えない
 * （使い始めの週を0円として数えて、見込みが小さく出ないため）。0週もありうる
 */
export function completedWeeks(txs: readonly Transaction[], today: string, weekStart: WeekStart): DateSpan[] {
  const live = txs.filter((t) => t.deletedAt === null);
  if (live.length === 0) return [];
  const first = live.reduce((min, t) => (t.date < min ? t.date : min), live[0].date);
  const out: DateSpan[] = [];
  let start = addDays(weekStartOf(today, weekStart), -7);
  while (out.length < ESTIMATE_WEEKS && start >= first) {
    out.push({ start, end: addDays(start, 6) });
    start = addDays(start, -7);
  }
  return out;
}

/** 予定出費を「済みにする」で結んだ支出の id（特別費の行で数えたものを、見込みに二重に入れないため） */
function plannedTxIds(planned: readonly PlannedExpense[]): Set<Id> {
  return new Set(planned.filter((p) => p.deletedAt === null && p.doneTxId).map((p) => p.doneTxId as Id));
}


export interface VariableEstimate {
  weeks: number;
  skipped: number;
  perWeek: number;
  /** 対象週の実績合計。予測額を内訳ごとに推定しない */
  daily: number;
  fromReserve: number;
}

type EstimateData = Pick<OutlookData, "accounts" | "transactions" | "categories" | "plannedExpenses">;

function eligibleExpenses(data: EstimateData) {
  const usable = usableAccountIds(data.accounts);
  const linked = plannedTxIds(data.plannedExpenses);
  return data.transactions.filter(t => t.deletedAt === null && t.type === "expense" &&
    usable.has(t.accountId) && !isPayrollDeduction(t) && !linked.has(t.id));
}

export function variableEstimate(data: EstimateData & Pick<OutlookData, "reserveMoves">, today: string, weekStart: WeekStart): VariableEstimate {
  const spans = completedWeeks(data.transactions, today, weekStart);
  const fixed = fixedCategoryIds(data.categories);
  const expenses = eligibleExpenses(data).filter(t => !t.recurringId && !(t.categoryId && fixed.has(t.categoryId)));
  const spent = spendByTx(data.reserveMoves);
  const totals: number[] = [];
  let daily = 0;
  let fromReserve = 0;
  for (const w of spans) {
    // 繰り返しの自動明細だけの週も外す。収入や振替だけでも記録のある週は残す。
    if (!data.transactions.some(t => t.deletedAt === null && !t.recurringId && w.start <= t.date && t.date <= w.end)) continue;
    let total = 0;
    for (const t of expenses) {
      if (t.date < w.start || t.date > w.end) continue;
      const amount = countedExpense(t);
      const reserve = Math.min(amount, spent.get(t.id) ?? 0);
      daily += amount - reserve;
      fromReserve += reserve;
      total += amount;
    }
    totals.push(total);
  }
  return { weeks: totals.length, skipped: spans.length - totals.length, perWeek: median(totals), daily, fromReserve };
}

/** 分類ごとの通常月額。繰り返しで作った明細も含め、登録方法の変更で二重に見込まない。 */
export function fixedEstimate(data: EstimateData & Pick<OutlookData, "recurrings">, today: string, settings: BudgetSettings) {
  const first = data.transactions.reduce((min, t) => t.deletedAt === null && t.date < min ? t.date : min, today);
  const periods = pastPeriods(today, settings, 3).filter(p => p.start >= first);
  const fixed = fixedCategoryIds(data.categories);
  const expenses = eligibleExpenses(data).filter(t => t.categoryId && fixed.has(t.categoryId));
  // 明細に元の予定日は保存されない。現行ルールで実日と一意に対応する分だけ戻す。
  const scheduled = new Map<Id, string>();
  const earliest = periods[periods.length - 1]?.start ?? periodStartOnOrBefore(today, settings);
  const rules = new Map(data.recurrings.map(r => [r.id, r]));
  const since = addDays(earliest, -10);
  for (const t of expenses) {
    if (!t.recurringId || t.date < since) continue;
    const rule = rules.get(t.recurringId);
    if (!rule || rule.holidayShift === "none") continue;
    const matches = occurrencesBetween({ ...rule, generatedThrough: undefined }, t.date, t.date);
    if (matches.length === 1) scheduled.set(t.id, matches[0].scheduled);
  }
  const totals = (start: string, end: string) => {
    const sums = new Map<Id, number>();
    for (const t of expenses) {
      const date = scheduled.get(t.id) ?? t.date;
      if (date < start || date > end || !t.categoryId) continue;
      sums.set(t.categoryId, (sums.get(t.categoryId) ?? 0) + countedExpense(t));
    }
    return sums;
  };
  const history = periods.map(p => totals(p.start, p.end));
  const monthly = new Map<Id, number>();
  for (const id of fixed) {
    const amount = median(history.map(h => h.get(id) ?? 0));
    if (amount > 0) monthly.set(id, amount);
  }
  return { periods: periods.length, monthly, totals };
}

/** 1週あたり → 日数ぶん（÷7 × 日数。円未満は四捨五入） */
export function scaleWeekly(perWeek: number, days: number): number {
  return Math.round((perWeek / 7) * days);
}

// ---- 表 ----

export interface OutlookPlanned {
  planned: PlannedExpense;
}

export interface OutlookColumn {
  start: string;
  end: string;
  /** 見込みを数えた日数（今の区切りは今日から終わりまで。次からは区切りの日数） */
  days: number;
  /** 期首：今の区切りは今日の使える資産（取り置きの分も含む。カードの未払いはマイナス）。次の区切りからは前の期末 */
  openAssets: number;
  /** ＋収入（下の4つの合計） */
  income: number;
  /** 給料明細のひな形の手取りの見込み（毎回変わる行は除く。支給する月だけ） */
  payrollItems: CommittedItem[];
  /** 収入の繰り返し・先の日付の収入 */
  otherIncomeItems: CommittedItem[];
  plannedIncome: number;
  plannedIncomeItems: PlannedIncome[];
  /** 前の区切りから今日までの未回収の立替の戻り（今の区切りだけ） */
  reimbIncome: number;
  /** −固定費（繰り返し・先の日付の明細・固定費の見込み） */
  fixed: number;
  fixedItems: CommittedItem[];
  fixedEstimate: number;
  fixedBreakdown: { id: Id; label: string; monthly: number; covered: number; amount: number }[];
  /** −変動費（見込み・変動費の分類の繰り返し・先の日付の明細）。見込みが出せない（0週）ときも繰り返し・先の日付は数える */
  variable: number;
  /** 変動費の見込み（0週なら null） */
  variableEstimate: number | null;
  variableItems: CommittedItem[];
  /** −特別費：済みでない予定出費（取り置きと結んでいても全額） */
  special: number;
  specialItems: OutlookPlanned[];
  closing: number;
  /** 収入 − 出費 */
  net: number;
  /** 期末が生活防衛資金を下回る */
  belowFund: boolean;
}

export interface Outlook {
  columns: OutlookColumn[];
  variable: VariableEstimate;
  fixedPeriods: number;
  excludedReimb: number;
  today: string;
  /** 今の区切りの期首のうち、取り置きの残高と生活防衛資金（期首の下の1行。ホームの使える額は画面で出す） */
  reserveTotal: number;
  defenseFund: number;
}

/** 先の日付の明細・繰り返しが、固定費か変動費か（支出は分類のお金の種類。使える資産の外への振替は固定費） */
function isFixedOut(t: { type: string; categoryId?: Id }, fixed: ReadonlySet<Id>): boolean {
  return t.type !== "expense" || (!!t.categoryId && fixed.has(t.categoryId));
}

/** 見通しの表をつくる */
export function buildOutlook(data: OutlookData, s: BudgetSettings, today: string, months: OutlookMonths): Outlook {
  const accounts = data.accounts.filter((a) => a.deletedAt === null);
  const txs = data.transactions.filter((t) => t.deletedAt === null);
  // 今日までの明細で残高を出す。先の日付の明細は、その日の区切りの収入・出費として数える
  const totals = summarizeAccounts(accounts, computeBalancesUntil(accounts, txs, today));
  const usableIds = usableAccountIds(accounts);
  const fixedIds = fixedCategoryIds(data.categories);
  const names = new Map(data.categories.map(c => [c.id, c.name]));
  const futureTxs = txs.filter((t) => t.date > today);
  const incomes = openPlannedIncomes(data.plannedIncomes ?? []);
  const openPlanned = sortPlanned(data.plannedExpenses.filter((p) => p.deletedAt === null && p.doneAt === undefined));
  const weekStart = s.weekStart ?? "monday";
  const variable = variableEstimate(data, today, weekStart);
  const fixed = fixedEstimate(data, today, s);
  // 先の日付の返金も割り当て済みとし、その明細の日に一度だけ収入にする。
  const { remaining } = computeAllocation(txs);
  const cutoff = pastPeriods(today, s, 1)[0].start;
  let reimbOutstanding = 0;
  let excludedReimb = 0;
  for (const t of txs) {
    if (t.date > today || !t.reimbursement) continue;
    const amount = remaining.get(t.id) ?? 0;
    if (t.date < cutoff) excludedReimb += amount;
    else reimbOutstanding += amount;
  }
  const lastAmounts = lastRecurringAmounts(txs);

  const spans = futurePeriods(today, s, months);
  // 繰り返しのある予定出費は、先の分も見込みとして入れる（v1.7.0）
  const planned = sortPlanned([...openPlanned, ...futureOccurrences(openPlanned, today.slice(0, 7), spans[spans.length - 1].end.slice(0, 7))]);
  const columns: OutlookColumn[] = [];
  let open = totals.usable;
  spans.forEach((span, i) => {
    const from = i === 0 ? today : span.start;
    const days = daysBetween(from, span.end) + 1;
    // 繰り返し：まだ明細になっていない分（作り済みの回は明細のほうで数える）。支出は分類のお金の種類で固定費か変動費へ
    // 月額から差し引くのは元の予定日の分。支出の表は下で実日を使う。
    // 表示範囲の外に動いた回も、まだ明細になっていなければここで数える。
    const covered = fixed.totals(span.start, span.end);
    for (const rec of data.recurrings) {
      if (rec.deletedAt !== null) continue;
      const tpl = expectedTemplate(rec, lastAmounts);
      const id = tpl.categoryId;
      if (tpl.type !== "expense" || !id || !fixed.monthly.has(id)) continue;
      const end = rec.endDate && rec.endDate < span.end ? rec.endDate : span.end;
      const dates = scheduledDates(rec, span.start, end).filter(d => !rec.generatedThrough || d > rec.generatedThrough);
      covered.set(id, (covered.get(id) ?? 0) + dates.length * outflowOf(tpl, usableIds));
    }
    const fixedItems: CommittedItem[] = [];
    const variableItems: CommittedItem[] = [];
    const flows = recurringFlows(data.recurrings, accounts, txs, from, span.end);
    for (const o of recurringOccurrencesBetween(data.recurrings, from, span.end)) {
      const tpl = expectedTemplate(o.recurring, lastAmounts);
      const out = outflowOf(tpl, usableIds);
      if (out <= 0) continue;
      (isFixedOut(tpl, fixedIds) ? fixedItems : variableItems).push({ kind: "recurring", date: o.date, label: tpl.content || "（内容なし）", amount: out });
    }
    for (const t of futureTxs) {
      if (t.date < from || t.date > span.end) continue;
      const out = outflowOf(t, usableIds);
      if (out > 0) (isFixedOut(t, fixedIds) ? fixedItems : variableItems).push({ kind: "future", date: t.date, label: t.content || "（内容なし）", amount: out });
    }
    const payrollItems = payrollIncomeBetween(data, from, span.end);
    const otherIncomeItems: CommittedItem[] = [...flows.in, ...futureTxFlows(futureTxs, usableIds, from, span.end).in];
    // 予定収入・予定出費：その区切りに入る月（月の1日が区切りの中）。今の区切りは、過ぎてしまった月のものも入れる
    const inSpan = (month: string) => `${month}-01` <= span.end && (i === 0 || `${month}-01` >= span.start);
    const plannedIncomeItems = incomes.filter((p) => inSpan(p.month));
    const plannedIncome = plannedIncomeItems.reduce((a, p) => a + p.amount, 0);
    const reimbIncome = i === 0 ? reimbOutstanding : 0;
    const sum = (list: readonly CommittedItem[]) => list.reduce((a, b) => a + b.amount, 0);
    const income = sum(payrollItems) + sum(otherIncomeItems) + plannedIncome + reimbIncome;

    const fixedBreakdown: OutlookColumn["fixedBreakdown"] = [];
    let fixedEst = 0;
    for (const [id, monthly] of fixed.monthly) {
      const registered = covered.get(id) ?? 0;
      const amount = Math.max(0, monthly - registered);
      fixedBreakdown.push({ id, label: names.get(id) || "未分類", monthly, covered: registered, amount });
      fixedEst += amount;
    }
    const variableEst = variable.weeks > 0 ? scaleWeekly(variable.perWeek, days) : null;
    const fixedTotal = sum(fixedItems) + fixedEst;
    const variableTotal = sum(variableItems) + (variableEst ?? 0);
    const specialItems = planned.filter((p) => inSpan(p.month)).map((p) => ({ planned: p }));
    const special = specialItems.reduce((a, p) => a + p.planned.amount, 0);
    const net = income - fixedTotal - variableTotal - special;
    const closing = open + net;
    columns.push({
      start: span.start,
      end: span.end,
      days,
      openAssets: open,
      income,
      payrollItems,
      otherIncomeItems,
      plannedIncome,
      plannedIncomeItems,
      reimbIncome,
      fixed: fixedTotal,
      fixedItems,
      fixedEstimate: fixedEst,
      fixedBreakdown,
      variable: variableTotal,
      variableEstimate: variableEst,
      variableItems,
      special,
      specialItems,
      closing,
      net,
      belowFund: closing < s.defenseFund,
    });
    open = closing;
  });
  return { columns, variable, today, excludedReimb, fixedPeriods: fixed.periods, reserveTotal: totalReserveBalance(data.reserves, data.reserveMoves), defenseFund: s.defenseFund };
}

export interface OutlookSummary {
  /** 期間の収入 − 出費（列の「収入−出費」の合計） */
  net: number;
  /** 期末の見込みが一番低い区切り（列がなければ null。同じ額なら早い区切り） */
  lowest: { start: string; end: string; closing: number } | null;
  /** 生活防衛資金を下回る見込みの区切りの数 */
  belowCount: number;
}

/** 6か月・1年の見通しの上に出す「まとめ」 */
export function summarizeOutlook(columns: readonly OutlookColumn[]): OutlookSummary {
  let lowest: OutlookSummary["lowest"] = null;
  let net = 0;
  let belowCount = 0;
  for (const c of columns) {
    net += c.net;
    if (c.belowFund) belowCount++;
    if (lowest === null || c.closing < lowest.closing) lowest = { start: c.start, end: c.end, closing: c.closing };
  }
  return { net, lowest, belowCount };
}

/** 最初に注意が必要な期末。後の赤字で先の防衛資金割れを隠さない。 */
export function firstOutlookWarning(columns: readonly OutlookColumn[]) {
  return columns.find(c => c.closing < 0 || c.belowFund);
}
