import type { Settings } from "./types.js";

export const APP_VERSION = "4.9.0";
/** 初期分類の作成・更新時刻（固定）。本人用の初期データの分類は、これより新しい updatedAt を持つので「更新する」で上書きできる。別の端末で初期分類を入れても同じ時刻になり、本人が変えたもの（これより後）が追加読み込みで「新しい方」になる */
export const SEED_TIMESTAMP = "2026-10-25T00:00:00.000Z";
export const APP_NAME = "家計簿";
export const BACKUP_APP_NAME = "kakeibo-app" as const;
export const BACKUP_SCHEMA_VERSION = 1 as const;

export const DB_NAME = "kakeibo-app";
/** 1: 全ストアを作成（transactions には索引を付ける）　2: subscriptionReviews（サブスクの見直し）を足す　3: plannedIncomes（予定収入）を足す　4: tags（自分で作るタグ）を足す（v3.0.0） */
export const DB_VERSION = 4;
export const SETTINGS_STORE = "settings";
export const SETTINGS_KEY = "app";

/** 画面に出すストア名 */
export const STORE_LABELS = {
  accounts: "資産",
  categories: "分類",
  transactions: "明細",
  recurrings: "繰り返し",
  favorites: "よく使う入力",
  payrolls: "給料明細",
  reserves: "目的別のお金",
  reserveMoves: "目的別のお金の出し入れ",
  plannedExpenses: "予定出費",
  plannedIncomes: "予定収入",
  budgetSnapshots: "予算の記録",
  cardStatements: "カードの請求",
  subscriptionReviews: "サブスクの見直し",
  tags: "タグ",
} as const;

/** transactions に付ける索引（約1万3千件を毎回全部読まないため） */
export const TRANSACTION_INDEXES = ["date", "accountId", "toAccountId", "categoryId", "updatedAt"] as const;

export function defaultSettings(): Settings {
  return {
    payday: 25,
    paydayHolidayShift: "before",
    defenseFund: 0,
    budgetMonthBoundary: "calendar",
    budgetMode: "auto",
    monthlyBudget: null,
    homeMainFigure: "remaining",
    weekStart: "monday",
    backupReminderDays: 14,
    lastBackupAt: null,
    simpleMode: false,
  };
}
