// 予定出費の「払った」を保存する（画面から呼ぶ。繰り返しがあれば次の1件も同時に作る。v1.7.0）
import { nowIso } from "./dateUtils";
import { completePlanned } from "./plannedLogic";
import { newBase, saveStores } from "./storage";
import type { PlannedExpense, Reserve, Transaction } from "./types";

/** 予定出費を支払いにして保存する（tx が null なら明細なし）。繰り返しがあれば次の分も作り、その分を返す */
export async function savePlannedPaid(
  p: PlannedExpense,
  tx: Pick<Transaction, "id" | "date"> | null,
  reserves: readonly Reserve[],
): Promise<PlannedExpense | undefined> {
  const reserveStillOpen = p.reserveId !== undefined && reserves.some((r) => r.id === p.reserveId && r.deletedAt === null && !r.closedAt);
  const { done, next } = completePlanned(p, tx, nowIso(), newBase(), reserveStillOpen);
  await saveStores({ plannedExpenses: next ? [done, next] : [done] });
  return next;
}
