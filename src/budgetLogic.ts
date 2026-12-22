// 使える額と、週・月の予算のロジック（画面から切り離した純粋なロジック）。
// 正本：05_開発・Webアプリ/17_家計簿/171_家計簿_初期仕様.md §6、172_家計簿_実装指示_段階6 §3・§4
//   使える額 ＝ 使える資産 − 生活防衛資金 − 取り置き残高 − 決まった出費（期限は次の給料日。給料日より前の収入は足さない）
import { computeBalances, summarizeAccounts } from "./accountLogic.js";
import { nextPayday, paydayOf } from "./businessDay.js";
import { fixedCategoryIds } from "./categoryLogic.js";
import { addDays, addMonths, daysInMonth, formatMonthDayWeekday, isLocalDate, toDateKey } from "./dateUtils.js";
import { openPlannedIncomes, plannedCommitted, plannedStatuses } from "./plannedLogic.js";
import { budgetForRange, dayAmountOn, dayTypeOf, LEGACY_PLAN_FROM, ruleAt } from "./dayBudgetLogic.js";
import type { DayBudgetEnv } from "./dayBudgetLogic.js";
import { formatYen, isYen } from "./money.js";
import { countedExpense, inRange, monthRange, weekRange, weekStartOf } from "./periodLogic.js";
import { reserveBalances, reserveSpentIn, spendByTx, surplusReserve, totalReserveBalance } from "./reserveLogic.js";
import { paydaysBetween, payrollIncomeBetween, recurringOccurrencesBetween } from "./scheduleLogic.js";
import type { Account, Base, Payroll, PlannedIncome, BudgetBasis, BudgetMode, BudgetPlanEntry, BudgetRule, BudgetSnapshot, Category, DataSet, DayType, HolidayShift, Id, Recurring, Settings, Transaction, TransactionTemplate, WeekStart } from "./types.js";

export type BudgetData = Pick<DataSet, "accounts" | "categories" | "transactions" | "recurrings" | "reserves" | "reserveMoves" | "plannedExpenses"> & {
  /** 給料明細のひな形（月の始まりが1日のとき、月の中の給料の見込みに使う。v4.1.0。省略は無し） */
  payrolls?: Payroll[];
  /** 予定収入（同上。省略は無し） */
  plannedIncomes?: PlannedIncome[];
};
/** weekStart は省略すると月曜始まり */
export type BudgetSettings = Pick<Settings, "payday" | "paydayHolidayShift" | "defenseFund" | "budgetMonthBoundary"> & {
  weekStart?: WeekStart;
  /** 予算の決め方（省略は自動）。manual は budgetPlans があるか、monthlyBudget が1円以上のときだけ効く */
  budgetMode?: BudgetMode;
  yutoriResumeFrom?: string;
  /** 週の余りの行き先の履歴（v4.9.0） */
  weekSurplus?: Settings["weekSurplus"];
  monthlyBudget?: number | null;
  /** 日ごとの予算（v1.5.0）。manual のとき、日の額のもとになる */
  budgetPlans?: BudgetPlanEntry[];
  dayTypeOverrides?: Record<string, string>;
};
type PaydaySettings = { payday: number; paydayHolidayShift: HolidayShift };

export interface DateSpan {
  start: string;
  end: string;
}

// ---- 日付 ----

/** a から b までの日数（b が後なら正） */
export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

/** その日より後（その日を含まない）で最初の給料日。給料日の当日は、次の区切りの始まりなので次の給料日を返す */
export function nextPaydayAfter(date: string, s: PaydaySettings): string {
  return nextPayday(addDays(date, 1), s);
}

/** その日以前で最後の給料日（その日が給料日ならその日） */
export function paydayOnOrBefore(date: string, s: PaydaySettings): string {
  const ym = date.slice(0, 7);
  let best = "";
  for (const k of [-2, -1, 0, 1]) {
    const d = paydayOf(addMonths(ym, k), s);
    if (d <= date && d > best) best = d;
  }
  return best;
}

/** その日を含む、給料日から次の給料日の前日までの区切り */
export function paydayPeriodOf(date: string, s: PaydaySettings): DateSpan {
  return { start: paydayOnOrBefore(date, s), end: addDays(nextPaydayAfter(date, s), -1) };
}

// ---- 月の始まり（v4.1.0：予算・集計・見通し・使える額の区切りを1つの設定にした。budgetMonthBoundary＝「月の始まり」） ----

/** 月の始まりが給料日か（そうでなければ1日） */
export function startsOnPayday(s: Pick<Settings, "budgetMonthBoundary">): boolean {
  return s.budgetMonthBoundary === "payday";
}

/** その日より後（その日を含まない）で最初の月の始まり。給料日なら次の給料日、1日なら次の月の1日 */
export function nextPeriodStartAfter(date: string, s: Pick<Settings, "budgetMonthBoundary"> & PaydaySettings): string {
  return startsOnPayday(s) ? nextPaydayAfter(date, s) : `${addMonths(date.slice(0, 7), 1)}-01`;
}

/** その日以前で最後の月の始まり（給料日、または1日） */
export function periodStartOnOrBefore(date: string, s: Pick<Settings, "budgetMonthBoundary"> & PaydaySettings): string {
  return startsOnPayday(s) ? paydayOnOrBefore(date, s) : `${date.slice(0, 7)}-01`;
}

/** 今日を含めて、次の給料日の前日までの日数（残り日数） */
export function daysLeftUntilPayday(today: string, s: PaydaySettings): number {
  return daysBetween(today, nextPaydayAfter(today, s));
}

// ---- 週 ----

/** 週の予算の記録（論理削除済みは除く） */
function weekSnapshots(snapshots: readonly BudgetSnapshot[]): BudgetSnapshot[] {
  return snapshots.filter((b) => b.deletedAt === null && b.period === "week").sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** その日を含む週の予算の記録（なければ undefined） */
export function findWeekContaining(snapshots: readonly BudgetSnapshot[], date: string): BudgetSnapshot | undefined {
  return weekSnapshots(snapshots).find((b) => b.start <= date && date <= b.end);
}

/**
 * 今日の週の期間（予算を決める単位）。
 *  ・今日を含む予算の記録があれば、その記録の期間（週の始まりを切り替えても、今週の予算は残す）
 *  ・なければ、設定の週の始まりで数えた週。ただし、すでに決めた週の終わりより前には広げない
 *    （週の始まりを切り替えた直後にできる短い週は、その残りの日数だけになる）
 */
export function weekSpanOf(today: string, s: { weekStart?: WeekStart }, snapshots: readonly BudgetSnapshot[]): DateSpan {
  const containing = findWeekContaining(snapshots, today);
  if (containing) return { start: containing.start, end: containing.end };
  const natural = weekRange(today, s.weekStart ?? "monday");
  let start = natural.start;
  for (const b of weekSnapshots(snapshots)) {
    if (b.end < today && b.end >= start) start = addDays(b.end, 1);
  }
  return { start, end: natural.end };
}

/** 期間の日数（初日と最終日を含む） */
function spanDays(span: DateSpan): number {
  return daysBetween(span.start, span.end) + 1;
}

// ---- 変動費 ----

/** 週・月の「使った額」に数える支出か：分類のお金の種類が変動費（v1.6.0。タグでは決めない）。給料明細の控除は入れない。fixed＝固定費の分類の id */
export function isVariableExpense(t: Transaction, fixed: ReadonlySet<Id>): boolean {
  if (t.deletedAt !== null || t.type !== "expense" || t.payrollId) return false;
  return !(t.categoryId && fixed.has(t.categoryId));
}

/** 変動費の額：立替分を除き、取り置きから払った分を除く（枠から減るので使える額は減らない）。取り置きをこえた分は数える */
export function variableAmount(t: Transaction, spent: ReadonlyMap<Id, number>, fixed: ReadonlySet<Id>): number {
  if (!isVariableExpense(t, fixed)) return 0;
  return Math.max(0, countedExpense(t) - (spent.get(t.id) ?? 0));
}

/** 期間の変動費の合計 */
export function variableSpent(txs: readonly Transaction[], span: DateSpan, spent: ReadonlyMap<Id, number>, fixed: ReadonlySet<Id>): number {
  let sum = 0;
  for (const t of txs) if (inRange(t.date, span)) sum += variableAmount(t, spent, fixed);
  return sum;
}

/** 日ごとの変動費（start から days 日分） */
export function variableByDay(txs: readonly Transaction[], start: string, days: number, spent: ReadonlyMap<Id, number>, fixed: ReadonlySet<Id>): Array<{ date: string; amount: number }> {
  const map = new Map<string, number>();
  for (const t of txs) {
    const a = variableAmount(t, spent, fixed);
    if (a > 0) map.set(t.date, (map.get(t.date) ?? 0) + a);
  }
  return Array.from({ length: days }, (_, i) => {
    const date = addDays(start, i);
    return { date, amount: map.get(date) ?? 0 };
  });
}

/**
 * 区切り（月）の中の週ごとの使った額（変動費）。週は weekStart で区切り、区切りの始まり・終わりで切る。
 * ホームの予算のカードで「今月」を選んだときの棒（v0.19.0）
 */
export function variableByWeek(txs: readonly Transaction[], span: DateSpan, weekStart: WeekStart, spent: ReadonlyMap<Id, number>, fixed: ReadonlySet<Id>): Array<{ start: string; end: string; amount: number }> {
  const weeks: Array<{ start: string; end: string; amount: number }> = [];
  let cur = span.start;
  while (cur <= span.end) {
    const weekEnd = addDays(weekStartOf(cur, weekStart), 6);
    const end = weekEnd < span.end ? weekEnd : span.end;
    weeks.push({ start: cur, end, amount: variableSpent(txs, { start: cur, end }, spent, fixed) });
    cur = addDays(end, 1);
  }
  return weeks;
}

export interface VariableCategoryTotal {
  id: Id | null;
  name: string;
  amount: number;
}

/** 期間の変動費を親分類でまとめる。金額の数え方は variableSpent と同じ */
export function variableCategoryTotals(
  txs: readonly Transaction[],
  categories: readonly Category[],
  span: DateSpan,
  spent: ReadonlyMap<Id, number>,
): VariableCategoryTotal[] {
  const fixed = fixedCategoryIds(categories);
  const byId = new Map(categories.map((category) => [category.id, category]));
  const totals = new Map<string, number>();
  for (const transaction of txs) {
    if (!inRange(transaction.date, span)) continue;
    const amount = variableAmount(transaction, spent, fixed);
    if (amount <= 0) continue;
    const category = transaction.categoryId ? byId.get(transaction.categoryId) : undefined;
    const parentId = category ? (category.parentId ?? category.id) : "";
    totals.set(parentId, (totals.get(parentId) ?? 0) + amount);
  }
  return [...totals.entries()]
    .map(([id, amount]) => ({
      id: id || null,
      name: id ? (byId.get(id)?.name ?? "分類不明") : "分類なし",
      amount,
    }))
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name, "ja"));
}

// ---- 分類の目安 ----

export interface CategoryTargetRow {
  id: Id;
  name: string;
  /** 区切りの中で使った額（払った出どころに関係なく、その分類の支出全部。立替分は除く） */
  spent: number;
  target: number;
  children?: CategoryTargetRow[];
  summed?: boolean;
}

/**
 * 月（区切り）の目安を入れた分類ごとの使った額。取り置きから払った分も数える（予算の「使った額」とは別の数え方）。
 * 給料明細の控除は数えない。使った割合が大きい順（同じなら並び順）。目安が1つも無ければ空
 */
export function categoryTargetRows(txs: readonly Transaction[], categories: readonly Category[], span: DateSpan): CategoryTargetRow[] {
  const targeted = categories.filter((c) => c.deletedAt === null && c.kind === "expense" && !!c.monthlyTarget);
  if (targeted.length === 0) return [];
  const spent = new Map<Id, number>();
  for (const t of txs) {
    if (t.deletedAt !== null || t.type !== "expense" || t.payrollId || !t.categoryId || !inRange(t.date, span)) continue;
    spent.set(t.categoryId, (spent.get(t.categoryId) ?? 0) + countedExpense(t));
  }
  const leaves = categories.filter((c) => c.deletedAt === null && c.kind === "expense" && c.parentId !== null);
  const groups = categories.filter((c) => c.deletedAt === null && c.kind === "expense" && c.parentId === null);
  return groups.map((p, i) => {
    const childTargets = leaves.filter((c) => c.parentId === p.id && !!c.monthlyTarget)
      .map((c) => ({ id: c.id, name: c.name, spent: spent.get(c.id) ?? 0, target: c.monthlyTarget! }));
    let row: CategoryTargetRow | null = null;
    if (p.monthlyTarget) row = { id: p.id, name: p.name, spent: leaves.filter((c) => c.parentId === p.id).reduce((n, c) => n + (spent.get(c.id) ?? 0), 0), target: p.monthlyTarget, children: childTargets };
    else if (childTargets.length >= 2) row = { id: p.id, name: p.name, spent: leaves.filter((c) => c.parentId === p.id).reduce((n, c) => n + (spent.get(c.id) ?? 0), 0), target: childTargets.reduce((n, c) => n + c.target, 0), children: childTargets, summed: true };
    else if (childTargets.length === 1) row = childTargets[0];
    return { row, i };
  }).filter((x): x is { row: CategoryTargetRow; i: number } => x.row !== null)
    .sort((a, b) => b.row.spent / b.row.target - a.row.spent / a.row.target || a.i - b.i)
    .map((x) => x.row);
}

// ---- 給料 ----

/** 初期分類「給与」（大分類）の ID。この下の分類の収入、または給料明細から入れた収入を「給料」とみなす */
export const SALARY_PARENT_ID = "seed:income:給与";

export function isSalaryIncome(t: Transaction, categories: ReadonlyMap<Id, Category>): boolean {
  if (t.deletedAt !== null || t.type !== "income") return false;
  if (t.payrollId || t.payrollBatchId) return true;
  const c = t.categoryId ? categories.get(t.categoryId) : undefined;
  return !!c && (c.id === SALARY_PARENT_ID || c.parentId === SALARY_PARENT_ID);
}

/** 期間の中に給料（給与の収入・給料明細）が入っているか */
export function salaryEntered(data: Pick<BudgetData, "categories" | "transactions">, span: DateSpan): boolean {
  const cats = new Map(data.categories.map((c) => [c.id, c]));
  return data.transactions.some((t) => inRange(t.date, span) && isSalaryIncome(t, cats));
}

/**
 * 区切りの中で入った給料の明細1枚分。自動の月の予算を「給料込み」で決めるための材料。
 *  ・最初に入った給料（給料明細から入れたもの＝payrollBatchId、または給与の分類の収入）を見つける
 *  ・給料明細から入れたものは payrollBatchId が同じ明細の全部（支給・控除・天引き）
 *  ・それ以外は、同じ日・同じ口座の給与の収入と、同じ日・同じ口座から出る控除（支出・振替）
 * 給料がまだ入っていなければ空。
 */
export function salaryBatchIn(data: Pick<BudgetData, "categories" | "transactions">, span: DateSpan): Transaction[] {
  const cats = new Map(data.categories.map((c) => [c.id, c]));
  const active = data.transactions.filter((t) => t.deletedAt === null);
  const firstSalary = active
    .filter((t) => inRange(t.date, span) && isSalaryIncome(t, cats))
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
  if (!firstSalary) return [];
  if (firstSalary.payrollBatchId) return active.filter((t) => t.payrollBatchId === firstSalary.payrollBatchId);
  return active.filter((t) => t.date === firstSalary.date && t.accountId === firstSalary.accountId && (t.type === "expense" || t.type === "transfer" || isSalaryIncome(t, cats)));
}

/** date が給料日（区切りの始まり）なら、その区切りで入った給料の明細1枚分のid。そうでなければ空 */
function salaryIdsAt(data: BudgetData, s: BudgetSettings, date: string): Set<Id> {
  // 月の始まりが1日のときは、月の中の給料は「収入の見込み」で数えるので足さない（二重に数えないため。v4.1.0）
  if (!startsOnPayday(s) || paydayOnOrBefore(date, s) !== date) return new Set();
  return new Set(salaryBatchIn(data, paydayPeriodOf(date, s)).map((t) => t.id));
}

// ---- 決まった出費 ----

export interface CommittedItem {
  /** future＝先の日付の明細（使える資産から出るもの。改善2） */
  kind: "recurring" | "planned" | "future";
  date: string;
  label: string;
  amount: number;
}

/** 使える資産に含まれる資産の ID（削除済みは除く。非表示は含む） */
export function usableAccountIds(accounts: readonly Account[]): Set<Id> {
  return new Set(accounts.filter((a) => a.deletedAt === null && a.includeInUsable).map((a) => a.id));
}

/**
 * 繰り返しのひな形が使える資産から出ていく額。
 *  支出（使える資産から）＝金額、振替（使える資産 → 含めない資産）＝金額＋手数料。使える資産どうしの振替・収入は 0
 */
export function outflowOf(tpl: TransactionTemplate, usable: ReadonlySet<Id>): number {
  if (tpl.type === "expense") return usable.has(tpl.accountId) ? Math.max(0, tpl.amount) : 0;
  if (tpl.type === "transfer") {
    if (!usable.has(tpl.accountId)) return 0;
    if (tpl.toAccountId && usable.has(tpl.toAccountId)) return 0;
    return Math.max(0, tpl.amount) + Math.max(0, tpl.fee ?? 0);
  }
  return 0;
}

/** 繰り返しのひな形が使える資産へ入る額（収入のみ） */
export function inflowOf(tpl: TransactionTemplate, usable: ReadonlySet<Id>): number {
  return tpl.type === "income" && usable.has(tpl.accountId) ? Math.max(0, tpl.amount) : 0;
}

/** 見込み額の繰り返しは、前回作った明細の金額（なければひな形の金額）で数える */
export function expectedTemplate(rec: Recurring, lastAmounts: ReadonlyMap<Id, number>): TransactionTemplate {
  if (!rec.estimated) return rec.template;
  const last = lastAmounts.get(rec.id);
  return last === undefined ? rec.template : { ...rec.template, amount: last };
}

/** 繰り返しごとの、いちばん新しい明細の金額 */
export function lastRecurringAmounts(txs: readonly Transaction[]): Map<Id, number> {
  const latest = new Map<Id, Transaction>();
  for (const t of txs) {
    if (t.deletedAt !== null || !t.recurringId) continue;
    const cur = latest.get(t.recurringId);
    if (!cur || t.date > cur.date || (t.date === cur.date && t.createdAt > cur.createdAt)) latest.set(t.recurringId, t);
  }
  return new Map([...latest].map(([id, t]) => [id, t.amount]));
}

/** 期間の繰り返しのうち、まだ明細になっていない予定の「出ていくお金」と「入るお金」 */
export function recurringFlows(
  recurrings: readonly Recurring[],
  accounts: readonly Account[],
  txs: readonly Transaction[],
  from: string,
  to: string,
  opts: { ignoreGenerated?: boolean } = {},
): { out: CommittedItem[]; in: CommittedItem[] } {
  const usable = usableAccountIds(accounts);
  const lastAmounts = lastRecurringAmounts(txs);
  const recs = opts.ignoreGenerated ? recurrings.map((r) => ({ ...r, generatedThrough: undefined })) : recurrings;
  const result = { out: [] as CommittedItem[], in: [] as CommittedItem[] };
  for (const o of recurringOccurrencesBetween(recs, from, to)) {
    const tpl = expectedTemplate(o.recurring, lastAmounts);
    const label = tpl.content || "（内容なし）";
    const out = outflowOf(tpl, usable);
    if (out > 0) result.out.push({ kind: "recurring", date: o.date, label, amount: out });
    const inflow = inflowOf(tpl, usable);
    if (inflow > 0) result.in.push({ kind: "recurring", date: o.date, label, amount: inflow });
  }
  return result;
}

// ---- 使える額 ----

export interface UsableResult {
  /** 計算した日（今日、またはある日の時点） */
  date: string;
  /** 次の給料日（この日の前日までが期限） */
  deadline: string;
  /** 残り日数（計算した日を含む。deadline − date） */
  days: number;
  usableAssets: number;
  defenseFund: number;
  reserveTotal: number;
  committedRecurring: number;
  committedPlanned: number;
  /** 先の日付の明細（使える資産から出るもの。次の給料日の前日まで）の合計 */
  committedFuture: number;
  committed: number;
  /** 月の始まりが1日のとき：月末までに入る収入の見込み（給料明細のひな形の手取り・予定収入・収入の繰り返し・先の日付の収入）。給料日のときは 0（v4.1.0） */
  expectedIncome: number;
  incomeItems: CommittedItem[];
  usable: number;
  /** 1日あたり（円未満は切り捨て。使える額がマイナスなら 0） */
  perDay: number;
  /** 1日あたりを、月の途中の収入の日までの額で抑えたか（v4.1.0 安全柵） */
  perDayCapped: boolean;
  items: CommittedItem[];
}

/**
 * 使える額。asOf が true のときは「その日の時点」の額：その日より前の明細と、その日の日付の収入だけで残高を計算する
 * （週の予算を月曜の時点で決める・給料日の時点で月の予算を決めるため）。include に明細のidを渡すと、日付にかかわらず残高に足す
 * （区切りの始まりより後の日付で入った給料の明細1枚分を足して、給料込みで決めるため）。
 * asOf でないときは「今日までの明細」で残高を計算し、先の日付の明細は含めない。
 * 先の日付の支出（使える資産から出るもの）で次の給料日の前日までのものは、決まった出費に入れる（使える資産どうしの振替は入れない）。
 */
export function calcUsable(data: BudgetData, s: BudgetSettings, date: string, opts: { asOf?: boolean; include?: ReadonlySet<Id> } = {}): UsableResult {
  const asOf = opts.asOf === true;
  const include = opts.include;
  const accounts = data.accounts.filter((a) => a.deletedAt === null);
  const txs = data.transactions.filter(
    (t) => t.deletedAt === null && (asOf ? t.date < date || (t.type === "income" && t.date === date) || (include?.has(t.id) ?? false) : t.date <= date),
  );
  const moves = data.reserveMoves.filter((m) => m.deletedAt === null && (!asOf || m.date < date));
  const totals = summarizeAccounts(accounts, computeBalances(accounts, txs));
  const reserveTotal = totalReserveBalance(data.reserves, moves);

  // 期限は次の月の始まり（給料日なら次の給料日、1日なら次の月の1日。v4.1.0）
  const deadline = nextPeriodStartAfter(date, s);
  const through = addDays(deadline, -1);
  const flows = recurringFlows(data.recurrings, accounts, txs, date, through, { ignoreGenerated: asOf });
  const committedRecurring = flows.out.reduce((sum, i) => sum + i.amount, 0);
  const planned = data.plannedExpenses.filter((p) => p.deletedAt === null);
  const statuses = plannedStatuses(planned, reserveBalances(moves));
  const committedPlanned = plannedCommitted(planned, statuses, through);
  const items: CommittedItem[] = [...flows.out];
  let committedFuture = 0;
  if (!asOf) {
    const usable = usableAccountIds(accounts);
    const spentMap = spendByTx(data.reserveMoves);
    for (const t of data.transactions) {
      if (t.deletedAt !== null || t.date <= date || t.date > through || (t.type !== "expense" && t.type !== "transfer")) continue;
      const out = Math.max(0, outflowOf(t, usable) - (spentMap.get(t.id) ?? 0));
      if (out <= 0) continue;
      committedFuture += out;
      items.push({ kind: "future", date: t.date, label: t.content || "（内容なし）", amount: out });
    }
  }
  for (const p of planned) {
    if (p.doneAt !== undefined || `${p.month}-01` > through) continue;
    const shortfall = statuses.get(p.id)?.shortfall ?? 0;
    if (shortfall > 0) items.push({ kind: "planned", date: `${p.month}-01`, label: p.name, amount: shortfall });
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));

  // 月の始まりが1日のとき：月の中に入る収入の見込みを足す（給料日始まりは区切りの中に給料が入らないので 0。v4.1.0）
  const incomeItems: CommittedItem[] = [];
  if (!startsOnPayday(s)) {
    const usableIds = usableAccountIds(accounts);
    // 今日が支給日でまだ入れていない給料も、今日入るものとして数える（入れた明細は残高のほうで数える）
    const from = date;
    incomeItems.push(...flows.in);
    incomeItems.push(...payrollIncomeBetween({ payrolls: (data.payrolls ?? []).filter((p) => usableIds.has(p.accountId)), transactions: data.transactions }, from, through));
    for (const t of data.transactions) {
      if (t.deletedAt !== null || t.type !== "income" || t.date > through) continue;
      // 残高に入っていない先の日付の収入（asOf はその日の収入まで残高に入る）
      if (asOf ? t.date <= date || (include?.has(t.id) ?? false) : t.date <= date) continue;
      const inflow = inflowOf(t, usableIds);
      if (inflow > 0) incomeItems.push({ kind: "future", date: t.date, label: t.content || "（内容なし）", amount: inflow });
    }
    // 予定収入は日がわからないので、その月の終わり（期限の前日を超えない）に入るとみる（安全柵で先に使いすぎないため）
    for (const p of openPlannedIncomes(data.plannedIncomes ?? [])) {
      if (p.month < date.slice(0, 7) || `${p.month}-01` > through) continue;
      if (p.accountId && !usableIds.has(p.accountId)) continue;
      const monthEnd = addDays(`${addMonths(p.month, 1)}-01`, -1);
      incomeItems.push({ kind: "planned", date: monthEnd < through ? monthEnd : through, label: p.name, amount: p.amount });
    }
    incomeItems.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
  }
  const expectedIncome = incomeItems.reduce((sum, i) => sum + i.amount, 0);

  const committed = committedRecurring + committedPlanned + committedFuture;
  const base = totals.usable - s.defenseFund - reserveTotal;
  const usable = base - committed + expectedIncome;
  const days = Math.max(1, daysBetween(date, deadline));
  let perDay = usable > 0 ? Math.floor(usable / days) : 0;
  let perDayCapped = false;
  // 安全柵（v4.1.0）：収入の日までは、その日までのお金で足りる1日あたりにする（月末までの収入を先に使ってしまわないため）
  for (const d of new Set(incomeItems.map((i) => i.date))) {
    if (d <= date) continue;
    const before = (list: readonly CommittedItem[]) => list.filter((i) => i.date < d).reduce((sum, i) => sum + i.amount, 0);
    const outBefore = before(items);
    const avail = base - outBefore + before(incomeItems);
    const cap = avail > 0 ? Math.floor(avail / Math.max(1, daysBetween(date, d))) : 0;
    if (cap < perDay) {
      perDay = cap;
      perDayCapped = true;
    }
  }
  return {
    date,
    deadline,
    days,
    usableAssets: totals.usable,
    defenseFund: s.defenseFund,
    reserveTotal,
    committedRecurring,
    committedPlanned,
    committedFuture,
    committed,
    expectedIncome,
    incomeItems,
    usable,
    perDay,
    perDayCapped,
    items,
  };
}

/** 画面に出す「基準にした数字」（BudgetSnapshot.basis） */
function basisOf(r: UsableResult): BudgetBasis {
  return {
    usableAssets: r.usableAssets,
    defenseFund: r.defenseFund,
    reserveTotal: r.reserveTotal,
    committed: r.committed,
    usable: r.usable,
    days: r.days,
    perDay: r.perDay,
  };
}

// ---- 予算の決め方 ----

export interface BudgetPlan {
  amount: number;
  end: string;
  basis: BudgetBasis;
}

/** basis の数字（数字でなければ undefined） */
function basisNum(basis: BudgetBasis, key: string): number | undefined {
  const v = basis[key];
  return typeof v === "number" ? v : undefined;
}

/**
 * 日ごとの予算のもとになる決め方（from の古い順）。
 * budgetPlans があればそれ。なければ、manual で monthlyBudget が1円以上なら、区切りの合計として効いているものとして扱う（旧設定との互換。
 * from は全期間にしておく：今の区切りの始まりにすると、区切りが変わるたびに前の区切りの日の額が0になり、過去の記録の計算し直しが狂うため）
 */
export function resolvePlans(s: Pick<BudgetSettings, "budgetMode" | "monthlyBudget" | "budgetPlans">): BudgetPlanEntry[] {
  if (s.budgetPlans && s.budgetPlans.length > 0) return [...s.budgetPlans].sort((a, b) => a.from.localeCompare(b.from));
  if (s.budgetMode === "manual" && isYen(s.monthlyBudget) && s.monthlyBudget > 0) {
    return [{ from: LEGACY_PLAN_FROM, rule: { kind: "monthTotal", amount: s.monthlyBudget } }];
  }
  return [];
}

/** 自分で決める予算が使えるか（予算の決め方が manual で、日の額のもとになる決め方がある） */
export function isManualBudget(s: BudgetSettings): boolean {
  return s.budgetMode === "manual" && resolvePlans(s).length > 0;
}

/** 予算の記録が「自分で決めた」ものか（旧方式の manual と、日ごとの額の daily） */
export function isManualSnapshot(b: BudgetSnapshot): boolean {
  return b.basis.mode === "manual" || b.basis.mode === "daily";
}

/**
 * 週の予算：週の初日の時点の1日あたり × その週のうち次の給料日の前日までの日数（最大でその週の日数。通常7日）。
 * 給料日からの分は tail で足す。end を渡さなければ初日から7日間。週の始まりを切り替えた直後の短い週は、end でその残りの日数にする。
 */
export function weekBudgetPlan(data: BudgetData, s: BudgetSettings, first: string, end: string = addDays(first, 6)): BudgetPlan {
  // 週の初日が給料日なら、その区切りで入った給料の明細1枚分を足して決める
  const r = calcUsable(data, s, first, { asOf: true, include: salaryIdsAt(data, s, first) });
  const headDays = Math.min(spanDays({ start: first, end }), r.days);
  const head = r.perDay * headDays;
  return { amount: head, end, basis: { ...basisOf(r), headDays, head } };
}

/** 給料日をまたぐ週の、給料日から週の最終日までの分：給料日の時点の1日あたり × 給料日から最終日までの日数 */
export function weekTailPlan(data: BudgetData, s: BudgetSettings, payday: string, last: string): { tail: number; tailDays: number; tailPerDay: number } {
  const r = calcUsable(data, s, payday, { asOf: true, include: salaryIdsAt(data, s, payday) });
  const tailDays = daysBetween(payday, last) + 1;
  return { tail: r.perDay * tailDays, tailDays, tailPerDay: r.perDay };
}

/**
 * 月の予算（区切りが給料日）：区切りの始まり（給料日）の時点の使える額。マイナスなら 0。
 * 給料の明細が区切りの始まりより後の日付（例：25日が日曜で給料日が23日、明細は25日）でも、
 * 区切りの始まりの前日までの残高に「区切りの中で入った給料の明細1枚分」を足して、給料込みで決める。
 */
export function monthBudgetPlanPayday(data: BudgetData, s: BudgetSettings, start: string): BudgetPlan {
  const include = new Set(salaryBatchIn(data, paydayPeriodOf(start, s)).map((t) => t.id));
  const r = calcUsable(data, s, start, { asOf: true, include });
  return { amount: Math.max(0, r.usable), end: addDays(r.deadline, -1), basis: basisOf(r) };
}

/** 月の予算（区切りが暦月）：1日の時点の「1日あたり × その月の日数」。使える額を超えない */
export function monthBudgetPlanCalendar(data: BudgetData, s: BudgetSettings, month: string): BudgetPlan {
  const range = monthRange(month);
  const r = calcUsable(data, s, range.start, { asOf: true });
  const [y, m] = month.split("-").map(Number);
  const monthDays = daysInMonth(y, m);
  // 月の始まりが1日なら、使える額の期限も月末（v4.1.0）。月の予算は1日の時点の月末までに使える額（月の中の収入の見込み込み）
  return { amount: Math.max(0, r.usable), end: range.end, basis: { ...basisOf(r), monthDays } };
}

/** 今の月の区切り（設定による） */
export function currentMonthSpan(s: BudgetSettings, today: string): DateSpan {
  return s.budgetMonthBoundary === "calendar" ? monthRange(today.slice(0, 7)) : paydayPeriodOf(today, s);
}

// ---- 自分で決める予算：日ごとの額（v1.5.0） ----

/** 日の額を数えるための材料（設定から）。plans を差し替えたいとき（保存前の確認）は第2引数 */
export function dayBudgetEnv(s: BudgetSettings, plans: readonly BudgetPlanEntry[] = resolvePlans(s)): DayBudgetEnv {
  return { plans, overrides: s.dayTypeOverrides, periodOf: (date) => currentMonthSpan(s, date) };
}

/**
 * ある週（など期間）の予算額。次の担当（ゆとりの週の余り）が使う。
 *  ・自分で決める予算：その期間の日の額の合計（週が区切りをまたいでもよい）
 *  ・自動：その週の記録の金額（記録がなければ null）。auto の計算そのものは変えない
 */
export function weekBudgetAmount(s: BudgetSettings, snapshots: readonly BudgetSnapshot[], span: DateSpan): number | null {
  if (isManualBudget(s)) return budgetForRange(dayBudgetEnv(s), span);
  return findSnapshot(snapshots, "week", span.start)?.amount ?? null;
}

/** 日ごとの額で決める予算（週・月の記録に入れる） */
export function dailyBudgetPlan(s: BudgetSettings, span: DateSpan): BudgetPlan {
  const amount = budgetForRange(dayBudgetEnv(s), span);
  return { amount, end: span.end, basis: { mode: "daily", days: spanDays(span) } };
}

/** 次の区切りの始まりの日 */
export function nextPeriodStart(s: BudgetSettings, today: string): string {
  return addDays(currentMonthSpan(s, today).end, 1);
}

/** 日の種類の付け替えシート用：その日の日の種類の選択肢と、今の種類・上書きの有無。「日の種類ごと」の日でなければ null */
export function dayTypeInfo(s: BudgetSettings, date: string): { types: DayType[]; typeId: string | null; overridden: boolean } | null {
  const rule = ruleAt(resolvePlans(s), date);
  if (!rule || rule.kind !== "dayTypes") return null;
  return { types: rule.types, typeId: dayTypeOf(rule, s.dayTypeOverrides, date), overridden: s.dayTypeOverrides?.[date] !== undefined };
}

/** ある日の種類を付け替えたあとの dayTypeOverrides（typeId が null、または元の種類と同じなら上書きを消す） */
export function overridesAfterPick(s: BudgetSettings, date: string, typeId: string | null): Record<string, string> {
  const next = { ...(s.dayTypeOverrides ?? {}) };
  const original = dayTypeOf(ruleAt(resolvePlans(s), date), undefined, date);
  if (typeId === null || typeId === original) delete next[date];
  else next[date] = typeId;
  return next;
}

export interface BudgetOverspend {
  /** 今日から今の区切りの終わりまでの日の額の合計 */
  total: number;
  /** 今日の使える額（マイナスは0） */
  usable: number;
  /** 今の使える額で区切りの終わりまで収まる1日の額 */
  fitPerDay: number;
  days: number;
}

/**
 * 逆転のチェック（保存前）：plans にしたとき、今日から今の区切りの終わりまでの日の額の合計が、今日の使える額をこえるか。
 * こえなければ null。保存はできる（注意を出すだけ）。
 */
export function budgetOverspend(data: BudgetData, s: BudgetSettings, plans: readonly BudgetPlanEntry[], today: string): BudgetOverspend | null {
  const end = currentMonthSpan(s, today).end;
  const total = budgetForRange(dayBudgetEnv(s, plans), { start: today, end });
  const usable = Math.max(0, calcUsable(data, s, today).usable);
  if (total <= usable) return null;
  const days = daysBetween(today, end) + 1;
  return { total, usable, fitPerDay: Math.floor(usable / days), days };
}

export function findSnapshot(snapshots: readonly BudgetSnapshot[], period: "week" | "month", start: string): BudgetSnapshot | undefined {
  return snapshots
    .filter((b) => b.deletedAt === null && b.period === period && b.start === start)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
}

/** 週の初日が給料日（区切りの始まり）で、まだ給料が入っていないか。入っていない間は週の予算を決めない */
export function weekWaitingForSalary(data: BudgetData, s: BudgetSettings, first: string): boolean {
  // 月の始まりが1日のときは待たない（月の中の給料は収入の見込みで数えるため。v4.1.0）
  return startsOnPayday(s) && paydayOnOrBefore(first, s) === first && !salaryEntered(data, paydayPeriodOf(first, s));
}

/** 期間の中の月の始まりの日（給料日、または1日） */
export function periodStartsBetween(s: BudgetSettings, from: string, to: string): string[] {
  if (startsOnPayday(s)) return paydaysBetween(s, from, to);
  const out: string[] = [];
  for (let ym = from.slice(0, 7); `${ym}-01` <= to; ym = addMonths(ym, 1)) if (`${ym}-01` >= from) out.push(`${ym}-01`);
  return out;
}

/** 月の予算（区切りが給料日）が、給料の入るのを待っているか */
export function monthWaitingForSalary(data: BudgetData, s: BudgetSettings, today: string): boolean {
  return s.budgetMonthBoundary === "payday" && !salaryEntered(data, paydayPeriodOf(today, s));
}

export interface BudgetContext {
  data: BudgetData;
  snapshots: readonly BudgetSnapshot[];
  settings: BudgetSettings;
  today: string;
  makeBase: () => Base;
  /** 決め直した時刻（ミリ秒） */
  nowMs: number;
}

function stamp(base: Base, period: "week" | "month", start: string, plan: BudgetPlan, existing?: BudgetSnapshot, recalculatedAt?: number): BudgetSnapshot {
  const basis = { ...plan.basis };
  if (recalculatedAt !== undefined) basis.recalculatedAt = recalculatedAt;
  return existing ? { ...existing, end: plan.end, amount: plan.amount, basis } : { ...base, period, start, end: plan.end, amount: plan.amount, basis };
}

/**
 * 給料日をまたぐ週の、給料日から日曜までの分を足した週の予算（足すものがなければ null）。
 * 足すのは、給料日が来て、その区切りの給料が入ってから（force なら給料を待たない）。
 * 自分で決める予算のときは足さない（週の予算＝その週の日の額の合計で、区切りをまたいでもそのまま数えるため）。
 */
export function weekWithTail(week: BudgetSnapshot, ctx: BudgetContext, force = false): BudgetSnapshot | null {
  const last = week.end;
  // 自分で決める予算は、週の予算がその週の日の額の合計なので、給料日からの分を足す必要がない
  if (isManualBudget(ctx.settings)) return null;
  // 週の途中の月の始まり（給料日、または1日。v4.1.0）
  const payday = periodStartsBetween(ctx.settings, addDays(week.start, 1), last)[0];
  if (!payday || payday > ctx.today) return null;
  if (!force) {
    if (week.basis.tail !== undefined) return null;
    if (startsOnPayday(ctx.settings) && !salaryEntered(ctx.data, paydayPeriodOf(payday, ctx.settings))) return null;
  }
  const t = weekTailPlan(ctx.data, ctx.settings, payday, last);
  const head = basisNum(week.basis, "head") ?? week.amount - (basisNum(week.basis, "tail") ?? 0);
  const basis: BudgetBasis = { ...week.basis, head, tail: t.tail, tailDays: t.tailDays, tailPerDay: t.tailPerDay };
  delete basis.mode;
  return { ...week, amount: head + t.tail, basis };
}

/** 予算の記録の入れ替え（同じidは新しいほうに）。あとの計算で、いま決めた分を見えるようにする */
function withSnapshots(snapshots: readonly BudgetSnapshot[], written: Iterable<BudgetSnapshot>): BudgetSnapshot[] {
  const map = new Map(snapshots.map((b) => [b.id, b]));
  for (const b of written) map.set(b.id, b);
  return [...map.values()];
}

/** 直近何週間に終わった日ごとの額の記録を、計算し直すか */
const RECALC_WEEKS = 8;

/** 日ごとの額の記録を作る・直す。金額・期間が同じなら何もしない（開くたびに書き込まない） */
function dailySnapshot(ctx: BudgetContext, period: "week" | "month", span: DateSpan, existing: BudgetSnapshot | undefined): BudgetSnapshot | null {
  const plan = dailyBudgetPlan(ctx.settings, span);
  if (existing && existing.basis.mode === "daily" && existing.amount === plan.amount && existing.end === plan.end) return null;
  return stamp(ctx.makeBase(), period, span.start, plan, existing, existing ? ctx.nowMs : undefined);
}

/**
 * 自分で決める予算のとき：今週・今月を日の額の合計で決め、日ごとの額で決めた直近8週間に終わった記録も計算し直す
 * （日の種類の付け替えや、遅れて決めた plans を反映するため）。旧方式（mode が manual）の過去の記録は触らない。
 */
function planBudgetsManual(ctx: BudgetContext): BudgetSnapshot[] {
  const { settings: s, today } = ctx;
  const out = new Map<Id, BudgetSnapshot>();

  const monthSpan = currentMonthSpan(s, today);
  const month = dailySnapshot(ctx, "month", monthSpan, findSnapshot(ctx.snapshots, "month", monthSpan.start));
  if (month) out.set(month.id, month);
  const snaps = withSnapshots(ctx.snapshots, out.values());

  const weekSpan = weekSpanOf(today, s, snaps);
  const week = dailySnapshot(ctx, "week", weekSpan, findSnapshot(snaps, "week", weekSpan.start));
  if (week) out.set(week.id, week);

  const since = addDays(today, -7 * RECALC_WEEKS);
  for (const b of ctx.snapshots) {
    if (b.deletedAt !== null || b.basis.mode !== "daily" || b.end >= today || b.end < since || out.has(b.id)) continue;
    const redo = dailySnapshot(ctx, b.period, { start: b.start, end: b.end }, b);
    if (redo) out.set(redo.id, redo);
  }
  return [...out.values()];
}

/**
 * 開いたとき・戻ったとき・日付が変わったときに、まだ決まっていない今週・今月の予算を決める。書き込む予算を返す。
 *  同じ期間の予算は2回作らない（すでにあれば何もしない）。
 */
export function planBudgets(ctx: BudgetContext): BudgetSnapshot[] {
  const { data, settings: s, today } = ctx;
  if (s.budgetMode === "none") return [];
  // 明細が1件もないうちは決めない(0円で決まってしまうため)
  if (!data.transactions.some((t) => t.deletedAt === null)) return [];
  if (isManualBudget(s)) return planBudgetsManual(ctx);
  const out = new Map<Id, BudgetSnapshot>();
  const span = weekSpanOf(today, s, ctx.snapshots);

  let week = findSnapshot(ctx.snapshots, "week", span.start);
  if (week && isManualSnapshot(week) && !weekWaitingForSalary(data, s, span.start)) {
    // 予算の決め方を「自分で決める」から自動に戻した直後：今週の記録を、自動の計算に入れ替える
    week = stamp(ctx.makeBase(), "week", span.start, weekBudgetPlan(data, s, span.start, span.end), week, ctx.nowMs);
    out.set(week.id, week);
  } else if (!week && !weekWaitingForSalary(data, s, span.start)) {
    week = stamp(ctx.makeBase(), "week", span.start, weekBudgetPlan(data, s, span.start, span.end));
    out.set(week.id, week);
  }
  if (week) {
    const withTail = weekWithTail(week, ctx);
    if (withTail) {
      week = withTail;
      out.set(week.id, week);
    }
  }

  const monthSpan = currentMonthSpan(s, today);
  const existingMonth = findSnapshot(ctx.snapshots, "month", monthSpan.start);
  if ((!existingMonth || isManualSnapshot(existingMonth)) && !monthWaitingForSalary(data, s, today)) {
    const plan = s.budgetMonthBoundary === "calendar" ? monthBudgetPlanCalendar(data, s, today.slice(0, 7)) : monthBudgetPlanPayday(data, s, monthSpan.start);
    const month = stamp(ctx.makeBase(), "month", monthSpan.start, plan, existingMonth, existingMonth ? ctx.nowMs : undefined);
    out.set(month.id, month);
  }
  return [...out.values()];
}

/** 今の額で決め直す（まだ決まっていなければ決める）。今週の予算。書き込む予算を返す */
export function planRecalcWeek(ctx: BudgetContext): BudgetSnapshot[] {
  if (ctx.settings.budgetMode === "none") return [];
  const span = weekSpanOf(ctx.today, ctx.settings, ctx.snapshots);
  const existing = findSnapshot(ctx.snapshots, "week", span.start);
  const plan = isManualBudget(ctx.settings) ? dailyBudgetPlan(ctx.settings, span) : weekBudgetPlan(ctx.data, ctx.settings, span.start, span.end);
  let week = stamp(ctx.makeBase(), "week", span.start, plan, existing, existing ? ctx.nowMs : undefined);
  const withTail = weekWithTail(week, ctx, true);
  if (withTail) week = withTail;
  return [week];
}

/**
 * 今の額で決め直す（まだ決まっていなければ決める）。今月の予算。給料日の区切りのときは、またぐ週の分も合わせて直す。
 * 自分で決める予算のときは、日の額の合計で決め直し、今週の予算も計算しなおす（画面の入口は出していない）。
 */
export function planRecalcMonth(ctx: BudgetContext): BudgetSnapshot[] {
  if (ctx.settings.budgetMode === "none") return [];
  const { data, settings: s, today } = ctx;
  const span = currentMonthSpan(s, today);
  const existing = findSnapshot(ctx.snapshots, "month", span.start);
  if (isManualBudget(s)) {
    const month = stamp(ctx.makeBase(), "month", span.start, dailyBudgetPlan(s, span), existing, existing ? ctx.nowMs : undefined);
    const out: BudgetSnapshot[] = [month];
    const snaps = withSnapshots(ctx.snapshots, out);
    for (const w of planRecalcWeek({ ...ctx, snapshots: snaps })) out.push(w);
    return out;
  }
  const plan = s.budgetMonthBoundary === "calendar" ? monthBudgetPlanCalendar(data, s, today.slice(0, 7)) : monthBudgetPlanPayday(data, s, span.start);
  const out: BudgetSnapshot[] = [stamp(ctx.makeBase(), "month", span.start, plan, existing, existing ? ctx.nowMs : undefined)];
  {
    const week = findWeekContaining(ctx.snapshots, span.start);
    const withTail = week ? weekWithTail(week, ctx, true) : null;
    if (withTail) out.push(withTail);
  }
  return out;
}

// ---- ホームの数字 ----

export interface BudgetFigure {
  start: string;
  end: string;
  snapshot: BudgetSnapshot | undefined;
  /** 給料明細（給料）が入るのを待って、まだ決めていない */
  waiting: boolean;
  spent: number;
  /** 予算 − 使った額（予算が決まっていなければ null）。マイナスならこえている */
  remaining: number | null;
  /** 画面に出す予算（予算が決まっていなければ null）。自分で決める予算が使い切れる上限より大きいときは上限（v1.2.0） */
  budget: number | null;
  /** budget を使い切れる上限に合わせたか */
  capped: boolean;
}

/**
 * 自分で決める予算を、使い切れる上限で抑える（v1.2.0。本人 2026-12-01「この値段より給料日までに使える額が少なくなってきたら
 * 給料日までに使える額で予算が組まれるのが自然」）。上限が無ければ予算のまま。
 */
export function cappedBudget(amount: number, cap: number | null): { budget: number; capped: boolean } {
  if (cap === null || cap >= amount) return { budget: amount, capped: false };
  return { budget: Math.max(0, cap), capped: true };
}

/** はじめて使う状態か：資産も明細もない（削除済みは数えない）。ホームの「はじめに」と、内訳・見通しの数字を隠すかの判定 */
export function isFirstUse(data: Pick<BudgetData, "accounts" | "transactions">): boolean {
  return !data.accounts.some((a) => a.deletedAt === null) && !data.transactions.some((t) => t.deletedAt === null);
}

export interface HomeSummary {
  usable: UsableResult;
  hasTransactions: boolean;
  /** 資産も明細もない（はじめて開いた人）。内訳の数字・見通しの表は出さず、「はじめに」を出す */
  firstUse: boolean;
  week: BudgetFigure & {
    bars: Array<{ date: string; amount: number }>;
    topCategories: VariableCategoryTotal[];
    /** 自分で決めているとき：棒ごとの日の額（線）。自動のときは null */
    dayAmounts: number[] | null;
    /** 「日の種類ごと」のとき：棒ごとの日の種類の id（休日の棒を濃くする・押して付け替える）。それ以外は null */
    dayTypeIds: Array<string | null> | null;
  };
  /** weeks：区切りの中の週ごとの使った額（「今月」の棒） */
  month: BudgetFigure & {
    weeks: Array<{ start: string; end: string; amount: number }>;
    topCategories: VariableCategoryTotal[];
    /** この区切りの中で、週の余りの行き先から使った額（予算の外。使った額には入らない）。行き先も旧「ゆとり」も無ければ null */
    surplusSpent: { id: Id; name: string; amount: number } | null;
  };
  /** 分類の目安（今月の区切りの中。目安を入れた分類だけ） */
  targets: CategoryTargetRow[];
  reserveTotal: number;
  /** 今の給料日が来ているのに給料がまだ入っていない（その給料日） */
  salaryPending: string | null;
  /** 予算を自分で決めているか（月の予算を設定の金額で決める） */
  manual: boolean;
  /**
   * 使い切れる上限（今の自動の計算）。自分で決めているときだけ。今日の時点で出す。
   * 週＝給料日までに使える額 ÷ 残り日数 × 7、月＝今日の使える額＋この区切りでもう使った額。使える額がマイナスなら 0
   */
  limit: { week: number; month: number | null } | null;
}

/**
 * 使い切れる上限（今の自動の計算）：週と月。どちらも**今日の時点**の使える額から出す（v0.18.1）。
 * 月＝今日の使える額（マイナスなら0）＋この区切りでもう使った額。区切りが暦月なら、使える額は「1日あたり × 月末までの日数」を超えない。
 * 以前は月を区切りの始まりの時点で出していたため、途中の残高修正・取り置き・含めない資産への移動が入らず、大きく出ていた。
 */
function autoLimits(data: BudgetData, s: BudgetSettings, today: string, usable: UsableResult, monthSpan: DateSpan, monthSpent: number): { week: number; month: number | null } {
  const left = Math.max(0, usable.usable);
  const week = left > 0 ? Math.floor((left * 7) / usable.days) : 0;
  let month: number | null = null;
  if (s.budgetMonthBoundary === "calendar") {
    // 期限が月末なので、今日の使える額がそのまま月の残り（v4.1.0）
    month = left + monthSpent;
  } else if (salaryEntered(data, monthSpan)) {
    month = left + monthSpent;
  }
  return { week, month };
}

/** ホームに出す数字を、まとめて計算する */
export function summarizeHome(data: BudgetData, snapshots: readonly BudgetSnapshot[], s: BudgetSettings, today: string): HomeSummary {
  const txs = data.transactions.filter((t) => t.deletedAt === null);
  const spentMap = spendByTx(data.reserveMoves);
  const usable = calcUsable(data, s, today);
  const fixed = fixedCategoryIds(data.categories);

  const weekSpan = weekSpanOf(today, s, snapshots);
  const weekSnap = findSnapshot(snapshots, "week", weekSpan.start);
  const weekSpent = variableSpent(txs, weekSpan, spentMap, fixed);

  const monthSpan = currentMonthSpan(s, today);
  const monthSnap = findSnapshot(snapshots, "month", monthSpan.start);
  const monthRangeNow = monthSnap ? { start: monthSnap.start, end: monthSnap.end } : monthSpan;
  const monthSpent = variableSpent(txs, monthRangeNow, spentMap, fixed);

  const manual = isManualBudget(s);
  const surplus = surplusReserve(s, data.reserves, today)?.reserve;
  const period = paydayPeriodOf(today, s);
  const limit = manual ? autoLimits(data, s, today, usable, monthSpan, monthSpent) : null;
  // 週の上限：今週もう使った額 ＋ 今日からの週の残りの日数ぶん（給料日までの1日あたり）
  const weekDaysLeft = Math.min(daysBetween(today, weekSpan.end) + 1, usable.days);
  const weekCap = limit ? weekSpent + Math.floor((Math.max(0, usable.usable) * weekDaysLeft) / usable.days) : null;
  const weekFig = weekSnap ? cappedBudget(weekSnap.amount, weekCap) : null;
  const barDates = variableByDay(txs, weekSpan.start, spanDays(weekSpan), spentMap, fixed);
  const dayEnv = manual ? dayBudgetEnv(s) : null;
  const dayAmounts = dayEnv ? barDates.map((b) => dayAmountOn(dayEnv, b.date)) : null;
  const dayTypeIds = dayEnv && barDates.some((b) => ruleAt(dayEnv.plans, b.date)?.kind === "dayTypes") ? barDates.map((b) => dayTypeOf(ruleAt(dayEnv.plans, b.date), s.dayTypeOverrides, b.date)) : null;
  const monthFig = monthSnap ? cappedBudget(monthSnap.amount, limit ? limit.month : null) : null;
  const salaryPending = today >= period.start && !salaryEntered(data, period) && txs.length > 0 ? period.start : null;

  return {
    usable,
    hasTransactions: txs.length > 0,
    firstUse: isFirstUse(data),
    week: {
      start: weekSpan.start,
      end: weekSpan.end,
      snapshot: weekSnap,
      waiting: !manual && !weekSnap && weekWaitingForSalary(data, s, weekSpan.start),
      spent: weekSpent,
      remaining: weekFig ? weekFig.budget - weekSpent : null,
      budget: weekFig ? weekFig.budget : null,
      capped: weekFig?.capped ?? false,
      bars: barDates,
      topCategories: variableCategoryTotals(txs, data.categories, weekSpan, spentMap).slice(0, 3),
      dayAmounts,
      dayTypeIds,
    },
    month: {
      start: monthRangeNow.start,
      end: monthRangeNow.end,
      snapshot: monthSnap,
      waiting: !manual && !monthSnap && monthWaitingForSalary(data, s, today),
      spent: monthSpent,
      remaining: monthFig ? monthFig.budget - monthSpent : null,
      budget: monthFig ? monthFig.budget : null,
      capped: monthFig?.capped ?? false,
      weeks: variableByWeek(txs, monthRangeNow, s.weekStart ?? "monday", spentMap, fixed),
      topCategories: variableCategoryTotals(txs, data.categories, monthRangeNow, spentMap).slice(0, 3),
      surplusSpent: surplus ? { id: surplus.id, name: surplus.name, amount: reserveSpentIn(data.reserveMoves, txs, surplus.id, monthRangeNow) } : null,
    },
    targets: categoryTargetRows(txs, data.categories, monthRangeNow),
    reserveTotal: usable.reserveTotal,
    salaryPending,
    manual,
    limit,
  };
}

/** バックアップのお知らせの文章（なければ null） */
export function backupNotice(s: Pick<Settings, "lastBackupAt" | "backupReminderDays">, hasTransactions: boolean, today: string): string | null {
  if (!hasTransactions) return null;
  if (s.lastBackupAt === null) return "まだバックアップを保存していません";
  const last = new Date(s.lastBackupAt);
  if (Number.isNaN(last.getTime())) return null;
  const lastDay = toDateKey(last);
  if (!isLocalDate(lastDay)) return null;
  const days = daysBetween(lastDay, today);
  return days >= s.backupReminderDays ? `最後のバックアップから${days}日たちました` : null;
}

/* ---- v2.1.0：予約した予算の変更（予算の決め方の画面の帯・ホームの当日の1行） ---- */

/** 予算の決め方を短い言葉に（「区切りの合計 60,000円」「1日 1,500円」「日の種類ごと（仕事日 1,000円・休日 3,000円）」） */
export function budgetRuleText(rule: BudgetRule): string {
  if (rule.kind === "monthTotal") return `区切りの合計 ${formatYen(rule.amount)}`;
  if (rule.kind === "perDay") return `1日 ${formatYen(rule.amount)}`;
  const parts = rule.types.filter((t) => t.amount > 0).map((t) => `${t.name} ${formatYen(t.amount)}`);
  return parts.length > 0 ? `日の種類ごと（${parts.join("・")}）` : "日の種類ごと";
}

/**
 * まだ効いていない（明日以降に始まる）予算の決め方。自分で決めているときだけ。いちばん早いもの。
 * 「次の区切りから」で保存すると、ここに入る（保存の形は今までどおり budgetPlans の1項目）。
 */
export function upcomingBudgetPlan(s: BudgetSettings, today: string): BudgetPlanEntry | null {
  if (!isManualBudget(s)) return null;
  return resolvePlans(s).find((p) => p.from > today) ?? null;
}

/** 予約した変更を取り消した決め方（明日以降に始まる項目を消す）。今日までに始まったものは変えない */
export function withoutUpcomingPlans(s: BudgetSettings, today: string): BudgetPlanEntry[] {
  return resolvePlans(s).filter((p) => p.from <= today);
}

/** 帯の文：「12/25(木)から、1日 1,500円 に変わります」 */
export function upcomingBudgetText(entry: BudgetPlanEntry, s?: BudgetSettings, today?: string): string {
  return `${changeStartText(entry.from, s, today)}から、${budgetRuleText(entry.rule)} に変わります`;
}

/** 予算の変え始め（v4.1.0）：今日から・来週から・来月から（来月＝月の始まりの設定での次の月） */
export type BudgetChangeStart = "today" | "week" | "month";

/** 変え始めの日 */
export function changeStartDate(when: BudgetChangeStart, s: BudgetSettings, today: string): string {
  if (when === "today") return today;
  if (when === "week") return addDays(weekStartOf(today, s.weekStart ?? "monday"), 7);
  return nextPeriodStart(s, today);
}

/** 変え始めの日の呼び方：「来週（12/14）」「来月（12/25）」。どちらでもなければ日付だけ */
export function changeStartText(from: string, s?: BudgetSettings, today?: string): string {
  if (s && today) {
    if (from === changeStartDate("week", s, today)) return `来週（${formatMonthDayWeekday(from)}）`;
    if (from === changeStartDate("month", s, today)) return `来月（${formatMonthDayWeekday(from)}）`;
  }
  return formatMonthDayWeekday(from);
}

/**
 * ホームの予算カードの当日だけの1行：今日から決め方が変わったとき（前の決め方があり、今日に始まる項目がある）。
 * 次の日には出さない（本人 2026-12-06「その案で出していいよ」）。初めて決めた日（前の決め方が無い）は出さない。
 */
export function budgetChangedTodayText(s: BudgetSettings, today: string): string | null {
  if (!isManualBudget(s)) return null;
  const plans = resolvePlans(s);
  const todayPlan = plans.find((p) => p.from === today);
  if (!todayPlan || !plans.some((p) => p.from < today)) return null;
  return `今日から予算の決め方が変わりました（${budgetRuleText(todayPlan.rule)}）`;
}
