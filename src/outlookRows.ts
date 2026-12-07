import type { OutlookColumn } from "./outlookLogic.js";

/** 一覧の4列に使う値。内訳は元の列データをそのまま使う。 */
export function outlookRow(column: OutlookColumn) {
  return {
    open: column.openAssets,
    income: column.income + column.plannedIncome + column.reimbIncome,
    expense: column.fixed + column.planned - column.plannedReserved + column.reserveIn + (column.variable ?? 0),
    close: column.closing,
  };
}
