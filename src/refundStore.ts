// 返品・キャンセルの返金の結びを、保存したデータにそろえる（v3.9.0）。保存・削除のあとと、アプリを開いたときに呼ぶ
import { nowIso } from "./dateUtils";
import { syncRefunds } from "./refundLogic";
import { getAll, saveRecords } from "./storage";

/** 直した明細の数を返す */
export async function syncRefundStore(): Promise<number> {
  const changed = syncRefunds(await getAll("transactions"), nowIso());
  if (changed.length > 0) await saveRecords("transactions", changed);
  return changed.length;
}
