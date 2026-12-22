// 集計の「収入の行き先」（v1.6.0）。額面＝100% の横帯：控除｜固定費｜変動費（目安を入れた分類ごと）｜取り置き・貯金｜残り。
// v1.10.0：手取り＝100% でも見られる（控除の行を出さない）。割合は基準（額面か手取り）に対して出し、こえたら 100% をこえる。
// 画面から切り離した純粋なロジック。数え方は集計の合計と同じ（立替分を除く。取り置きから払った分も数える）。
import { usableAccountIds } from "./budgetLogic.js";
import { costTypeOf } from "./categoryLogic.js";
import { countedExpense, inRange, summarize } from "./periodLogic.js";
import type { AppliedReturns, DateRange } from "./periodLogic.js";
import { moveDelta } from "./reserveLogic.js";
import type { Account, Category, Id, Reserve, ReserveMove, Transaction } from "./types.js";

/** 割合の基準。gross＝額面、takeHome＝手取り（額面−控除） */
export type DestinationBasis = "gross" | "takeHome";

export type DestinationKey = "deduction" | "fixed" | "variable" | "other" | "savings" | "remaining";

export interface DestinationSegment {
  /** 変動費は分類ごと（variable）と、目安のない分（other＝その他の変動費） */
  key: DestinationKey;
  /** 変動費（分類ごと）のときだけ：分類の id */
  categoryId?: Id;
  label: string;
  amount: number;
  /** 帯の全体に対する割合（0〜1）。帯の幅に使う */
  ratio: number;
  /** 基準（額面か手取り）に対する割合。こえたときは合計が 1 をこえる。画面の数字はこちら */
  baseRatio: number;
  /** 行を開いたときの内訳。割合の分母は帯ではなく基準 */
  details: DestinationDetail[];
}

export interface DestinationDetail {
  id: string;
  label: string;
  amount: number;
  /** 基準（額面か手取り）に対する割合 */
  baseRatio: number;
}

export interface Destination {
  /** 額面（期間の収入。給料明細を使っていなければ手取りと同じ） */
  gross: number;
  deduction: number;
  takeHome: number;
  /** 割合の基準。控除が無ければ額面と手取りは同じ */
  basis: DestinationBasis;
  /** 基準の金額（basis が gross なら額面、takeHome なら手取り） */
  base: number;
  /** 帯の中での基準（100%）の位置（0〜1）。こえていなければ 1 */
  baseLine: number;
  segments: DestinationSegment[];
  /** 行き先の合計が基準をこえた額（こえていなければ 0。こえたときは帯を行き先の合計の幅にし、基準の位置に線を引く） */
  over: number;
  /** 行き先の合計の基準に対する割合（こえたら 1 をこえる） */
  usedRatio: number;
}

export interface DestinationData {
  transactions: readonly Transaction[];
  categories: readonly Category[];
  accounts: readonly Account[];
  reserveMoves: readonly ReserveMove[];
  reserves?: readonly Reserve[];
}

type DetailAmounts = Map<string, { label: string; amount: number }>;

function detailRows(amounts: DetailAmounts, base: number): DestinationDetail[] {
  return [...amounts].filter(([, value]) => value.amount !== 0)
    .sort((a, b) => b[1].amount - a[1].amount || a[1].label.localeCompare(b[1].label, "ja"))
    .map(([id, value]) => ({ id, label: value.label, amount: value.amount, baseRatio: value.amount / base }));
}

function add(amounts: DetailAmounts, id: string, label: string, amount: number): void {
  amounts.set(id, { label, amount: (amounts.get(id)?.amount ?? 0) + amount });
}

/** 取り置き・貯金＝期間の取り置きの残高の増え（入れた−戻した−使った。マイナスは 0）＋使える資産から含めない資産への振替（差し引き。マイナスは 0） */
function savingsOf(data: DestinationData, range: DateRange): number {
  const reserve = data.reserveMoves.filter((m) => m.deletedAt === null && inRange(m.date, range)).reduce((sum, m) => sum + moveDelta(m), 0);
  const usable = usableAccountIds(data.accounts);
  let moved = 0;
  for (const t of data.transactions) {
    if (t.deletedAt !== null || t.type !== "transfer" || !t.toAccountId || !inRange(t.date, range)) continue;
    const from = usable.has(t.accountId);
    const to = usable.has(t.toAccountId);
    if (from && !to) moved += t.amount;
    else if (!from && to) moved -= t.amount;
  }
  return Math.max(0, reserve) + Math.max(0, moved);
}

/** 収入の行き先。収入が無い期間（手取りの基準で手取りが 0 以下のときも）は null */
export function incomeDestination(data: DestinationData, range: DateRange, applied?: AppliedReturns, basis: DestinationBasis = "gross"): Destination | null {
  const gross = summarize(data.transactions, range, applied).income;
  if (gross <= 0) return null;
  const byId = new Map(data.categories.map((c) => [c.id, c]));
  let deduction = 0;
  let fixed = 0;
  const deductions: DetailAmounts = new Map();
  const fixedDetails: DetailAmounts = new Map();
  const variableDetails = new Map<Id, DetailAmounts>();
  const otherDetails: DetailAmounts = new Map();
  const variableBy = new Map<Id, number>();
  let variable = 0;
  for (const t of data.transactions) {
    if (t.deletedAt !== null || t.type !== "expense" || !inRange(t.date, range)) continue;
    const a = countedExpense(t);
    const c = t.categoryId ? byId.get(t.categoryId) : undefined;
    if (t.payrollId) {
      deduction += a;
      const label = t.memo.trim() || c?.name || "控除";
      add(deductions, label, label, a);
    } else if (c && costTypeOf(c) === "fixed") {
      fixed += a;
      add(fixedDetails, c.id, c.name, a);
    }
    else {
      variable += a;
      const parent = c?.parentId ? byId.get(c.parentId) : undefined;
      const selected = parent?.monthlyTarget ? parent : c?.monthlyTarget ? c : undefined;
      if (selected) {
        variableBy.set(selected.id, (variableBy.get(selected.id) ?? 0) + a);
        const details = variableDetails.get(selected.id) ?? new Map();
        add(details, c?.id ?? "unknown", c?.name ?? "分類不明", a);
        variableDetails.set(selected.id, details);
      } else add(otherDetails, parent?.id ?? c?.id ?? "unknown", parent?.name ?? (c?.parentId ? "分類不明" : c?.name ?? "分類不明"), a);
    }
  }
  const savings = savingsOf(data, range);
  const takeHome = gross - deduction;
  const base = basis === "takeHome" ? takeHome : gross;
  if (base <= 0) return null;
  const parts: Array<Omit<DestinationSegment, "ratio" | "baseRatio">> = [];
  if (deduction > 0 && basis === "gross") parts.push({ key: "deduction", label: "控除", amount: deduction, details: detailRows(deductions, base) });
  if (fixed > 0) parts.push({ key: "fixed", label: "固定費", amount: fixed, details: detailRows(fixedDetails, base) });
  let targeted = 0;
  [...variableBy.entries()]
    .sort((a, b) => b[1] - a[1])
    .forEach(([id, amount]) => {
      if (amount <= 0) return;
      targeted += amount;
      parts.push({ key: "variable", categoryId: id, label: byId.get(id)?.name ?? "分類不明", amount, details: detailRows(variableDetails.get(id) ?? new Map(), base) });
    });
  const other = variable - targeted;
  if (other > 0) parts.push({ key: "other", label: variableBy.size > 0 ? "その他の変動費" : "変動費", amount: other, details: detailRows(otherDetails, base) });
  if (savings > 0) {
    const reserveAmounts: DetailAmounts = new Map();
    const reserveNames = new Map((data.reserves ?? []).map((r) => [r.id, r.name]));
    for (const move of data.reserveMoves) {
      if (move.deletedAt !== null || !inRange(move.date, range)) continue;
      add(reserveAmounts, move.reserveId, reserveNames.get(move.reserveId) ?? "目的別のお金", moveDelta(move));
    }
    const reserveTotal = [...reserveAmounts.values()].reduce((sum, value) => sum + value.amount, 0);
    if (reserveTotal <= 0) reserveAmounts.clear();
    const transferAmount = savings - Math.max(0, reserveTotal);
    if (transferAmount > 0) add(reserveAmounts, "transfer", "含めない資産への振替", transferAmount);
    parts.push({ key: "savings", label: "目的別・ほかの資産", amount: savings, details: detailRows(reserveAmounts, base) });
  }
  const used = parts.reduce((s, p) => s + p.amount, 0);
  const over = Math.max(0, used - base);
  const remaining = Math.max(0, base - used);
  if (remaining > 0) parts.push({ key: "remaining", label: "残り", amount: remaining, details: [] });
  const whole = Math.max(base, used);
  return {
    gross,
    deduction,
    takeHome,
    basis,
    base,
    baseLine: base / whole,
    segments: parts.map((p) => ({ ...p, ratio: p.amount / whole, baseRatio: p.amount / base })),
    over,
    usedRatio: used / base,
  };
}
