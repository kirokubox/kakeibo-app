import type { OutlookColumn } from "./outlookLogic.js";

/** 一覧の4列に使う値（期首・収入・出費・期末）。出費＝固定費＋変動費＋特別費（v4.2.0）。内訳は元の列データをそのまま使う */
export function outlookRow(column: OutlookColumn) {
  return {
    open: column.openAssets,
    income: column.income,
    expense: column.fixed + column.variable + column.special,
    close: column.closing,
  };
}
