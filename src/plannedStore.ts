// 予定出費の「払った」を保存する（画面から呼ぶ。繰り返しがあれば次の1件も同時に作る。v1.7.0）
import { nowIso } from "./dateUtils";
import { applyPartial, canSettle, completePlanned, isPlannedDone } from "./plannedLogic";
import { getAll, newBase, saveStores } from "./storage";
import type { Id, PlannedExpense, Reserve, Transaction } from "./types";

/** 明細なしで済みにして保存する。繰り返しがあれば次の分も作り、その分を返す（明細があるときは applyPlannedChoice） */
export async function savePlannedPaid(p: PlannedExpense, reserves: readonly Reserve[]): Promise<PlannedExpense | undefined> {
  return (await completeAndSave(p, null, reserves)).next;
}

async function completeAndSave(p: PlannedExpense, tx: Pick<Transaction, "id" | "date"> | null, reserves: readonly Reserve[]) {
  const reserveStillOpen = p.reserveId !== undefined && reserves.some((r) => r.id === p.reserveId && r.deletedAt === null && !r.closedAt);
  const { done, next } = completePlanned(p, tx, nowIso(), newBase(), reserveStillOpen);
  await saveStores({ plannedExpenses: next ? [done, next] : [done] });
  return { done, next };
}

/** 払ったあとの予定の扱い（v4.9.0）：残りの額にする／済みにする */
export type PlannedChoice = "partial" | "done";

/** 書いた変更（「元に戻す」で予定も戻すために持つ） */
export interface PlannedChange {
  before: PlannedExpense;
  after: PlannedExpense;
  next?: PlannedExpense;
}

/** 選んだ扱いを保存する。直前に読み直し、予定がもう済み・消えている、明細が支出でない・ほかの予定に使ってあるなら何もしない（null） */
export async function applyPlannedChoice(plannedId: Id, choice: PlannedChoice, tx: Transaction, reserves: readonly Reserve[]): Promise<PlannedChange | null> {
  const all = await getAll("plannedExpenses");
  const before = all.find((p) => p.id === plannedId && p.deletedAt === null);
  if (!before || isPlannedDone(before) || !canSettle(tx, all)) return null;
  if (choice === "done") {
    const { done, next } = await completeAndSave(before, tx, reserves);
    return { before, after: done, ...(next ? { next } : {}) };
  }
  const after = applyPartial(before, tx, all);
  if (!after) return null;
  await saveStores({ plannedExpenses: [after] });
  return { before, after };
}

/** 支払いの「元に戻す」に合わせて、予定も変える前へ戻す。そのあとに予定が直されていたら触らない */
export async function undoPlannedChange(change: PlannedChange): Promise<void> {
  const all = await getAll("plannedExpenses");
  const now = all.find((p) => p.id === change.before.id);
  if (!now || now.deletedAt !== null || now.amount !== change.after.amount || now.doneAt !== change.after.doneAt) return;
  const next = change.next ? all.find((p) => p.id === change.next!.id && p.deletedAt === null && !isPlannedDone(p)) : undefined;
  await saveStores({ plannedExpenses: [change.before, ...(next ? [{ ...next, deletedAt: nowIso() }] : [])] });
}
