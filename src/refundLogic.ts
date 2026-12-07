// 返品・キャンセルの返金（v3.9.0。画面から切り離した純粋なロジック）。
// 返金 = 収入「一時収入＞返金」に付く refunds（どの支出を返したか）。返ってきた額は元の支出の refunded に持ち、
// 予算・集計・目安では元の支出を「返ってきた分を引いた額」で、買った日に数える。返金の収入は収入に数えない。
// 口座の残高は、返金の収入の日に増える（いつもの収入と同じ）。
import { reimbAmountOf } from "./reimburseLogic.js";
import type { Id, Transaction } from "./types.js";

/** 初期分類「一時収入＞返金」のID。本人が名前を変えても同じIDで判定する */
export const REFUND_CATEGORY_ID = "seed:income:一時収入/返金";

/** 収入の下書きに「返金した支出」の行を出すか */
export function isRefundCategory(categoryId: Id | null | undefined): boolean {
  return categoryId === REFUND_CATEGORY_ID;
}

/** 返金の収入か（結んだ支出があるもの） */
export function isLinkedRefund(t: Pick<Transaction, "type" | "refunds">): boolean {
  return t.type === "income" && t.refunds !== undefined;
}

/** 返金で返ってきた額（支出の金額から立替を除いた額を超えない） */
export function refundedOf(t: Transaction): number {
  if (t.type !== "expense" || !t.refunded) return 0;
  return Math.max(0, Math.min(t.refunded, t.amount - reimbAmountOf(t)));
}

/** 支出ごとの、返金の合計（削除していない返金・削除していない支出だけ）。excludeId の返金は数えない */
export function refundTotals(txs: readonly Transaction[], excludeId?: Id): Map<Id, number> {
  const expenses = new Set(txs.filter((t) => t.deletedAt === null && t.type === "expense").map((t) => t.id));
  const map = new Map<Id, number>();
  for (const t of txs) {
    if (t.deletedAt !== null || t.id === excludeId || t.type !== "income" || !t.refunds || !isRefundCategory(t.categoryId)) continue;
    if (!expenses.has(t.refunds.txId)) continue;
    map.set(t.refunds.txId, (map.get(t.refunds.txId) ?? 0) + Math.max(0, t.amount));
  }
  return map;
}

/** 支出のうち、まだ返金で返せる額（支出 − 立替 − ほかの返金。excludeId は編集中の返金） */
export function refundableOf(expense: Transaction, txs: readonly Transaction[], excludeId?: Id): number {
  return Math.max(0, expense.amount - reimbAmountOf(expense) - (refundTotals(txs, excludeId).get(expense.id) ?? 0));
}

/**
 * 返金の結びを保存したデータにそろえる。直す明細だけを返す（updatedAt は now）。
 *  - 支出の refunded ＝ その支出を指す返金の合計（無ければ消す）
 *  - 指す支出が無い・削除済み・支出でない返金は、結びを外す（ふつうの収入に戻る）
 *  - 返金の分類でなくなった収入も、結びを外す
 */
export function syncRefunds(txs: readonly Transaction[], now: string): Transaction[] {
  const totals = refundTotals(txs);
  const expenses = new Set(txs.filter((t) => t.deletedAt === null && t.type === "expense").map((t) => t.id));
  const out: Transaction[] = [];
  for (const t of txs) {
    if (t.deletedAt !== null) continue;
    if (t.type === "expense") {
      const want = totals.get(t.id) ?? 0;
      if ((t.refunded ?? 0) !== want) {
        const next: Transaction = { ...t, updatedAt: now };
        if (want > 0) next.refunded = want;
        else delete next.refunded;
        out.push(next);
      }
    } else {
      const badLink = t.refunds !== undefined && (t.type !== "income" || !isRefundCategory(t.categoryId) || !expenses.has(t.refunds.txId));
      if (badLink || t.refunded !== undefined) {
        const next: Transaction = { ...t, updatedAt: now };
        if (badLink) delete next.refunds;
        delete next.refunded;
        out.push(next);
      }
    }
  }
  return out;
}

/** 返金した支出を選ぶ候補：返金の日より前（同じ日を含む）で、まだ返せる額がある支出。新しい順。直近 days 日 */
export function refundCandidates(txs: readonly Transaction[], refundDate: string, excludeId?: Id, days = 120): Array<{ tx: Transaction; refundable: number }> {
  const from = new Date(`${refundDate}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - days);
  const start = from.toISOString().slice(0, 10);
  const totals = refundTotals(txs, excludeId);
  return txs
    .filter((t) => t.deletedAt === null && t.type === "expense" && t.date <= refundDate && t.date >= start)
    .map((tx) => ({ tx, refundable: Math.max(0, tx.amount - reimbAmountOf(tx) - (totals.get(tx.id) ?? 0)) }))
    .filter((x) => x.refundable > 0)
    .sort((a, b) => b.tx.date.localeCompare(a.tx.date) || b.tx.createdAt.localeCompare(a.tx.createdAt));
}
