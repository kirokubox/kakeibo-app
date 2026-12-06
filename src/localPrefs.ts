// 端末ごとの小さな好み（最後に選んだ表示など）。localStorage が使えなくても動くよう、読み書きは必ず握りつぶす

export const PREF_ENTRIES_MODE = "kakeibo-app:entriesMode";
export const PREF_LAST_ACCOUNT = "kakeibo-app:lastAccountId";
export const PREF_OUTLOOK_MONTHS = "kakeibo-app:outlookMonths";
/** 集計の「収入の行き先」の基準（"takeHome"＝手取り・初めの値、"gross"＝額面）。v1.10.0 */
export const PREF_DEST_BASIS = "kakeibo-app:destinationBasis";
/** 給料明細のひな形の最初の説明を閉じたか（"1" なら二度と出さない） */
export const PREF_PAYROLL_INTRO = "kakeibo-app:payrollIntroSeen";

export function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writePref(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 保存できなくても動く
  }
}
