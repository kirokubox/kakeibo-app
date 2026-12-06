// 設定の中の画面を、外（ホーム・入力・集計など）から直接開くための指定（v1.9.0）。画面から切り離した純粋なロジック。
import type { CategoryKind, Id } from "./types.js";

/** 設定の中で開く先。指定しなければ設定の一番上 */
export type SettingsTarget =
  /** データの節（バックアップから追加の案内から） */
  | { page: "data" }
  /** 給料日の数字のシート */
  | { page: "payday" }
  /** 生活防衛資金の数字のシート */
  | { page: "defenseFund" }
  /** 予算の決め方（日の額・日の種類） */
  | { page: "budgetRule" }
  /** 日の種類のカレンダー */
  | { page: "dayTypeCalendar" }
  /** 分類の目安の一覧 */
  | { page: "targets" }
  /** 支出・収入の分類。groupId＝その大分類の画面、leafId＝その小分類の編集、newLeafIn＝その大分類に小分類を追加、newGroup＝大分類を追加 */
  | { page: "categories"; kind: CategoryKind; groupId?: Id; leafId?: Id; newLeafIn?: Id; newGroup?: boolean }
  /** 繰り返し。recurringId があればその繰り返しの編集まで */
  | { page: "recurring"; recurringId?: Id }
  | { page: "favorites" }
  /** 自分で作るタグの一覧（v3.0.0） */
  | { page: "tags" }
  /** 給料明細のひな形。payrollId＝そのひな形の編集、newTemplate＝新しいひな形 */
  | { page: "payroll"; payrollId?: Id; newTemplate?: boolean };

/** 設定の画面が最初に出す状態（SettingsView の state の初期値） */
export interface SettingsStart {
  /** 数字のシート */
  sheet: "payday" | "fund" | null;
  budgetPage: null | "rule" | "calendar" | "targets";
  /** 分類の画面（開く先の指定ごと） */
  categories: null | { kind: CategoryKind; groupId?: Id; leafId?: Id; newLeafIn?: Id; newGroup?: boolean };
  inputPage: null | { page: "recurring"; recurringId?: Id } | { page: "favorites" } | { page: "tags" } | { page: "payroll"; payrollId?: Id; newTemplate?: boolean };
  /** 一番上の画面で、ここまでスクロールする */
  scrollTo: "data" | null;
  /** 外から直接開いた（戻る・閉じるで、設定の一番上ではなく、開いた元の画面へ戻る） */
  direct: boolean;
}

/** 開く先の指定を、設定の画面の初期状態にする。指定なし（設定を開いただけ）は一番上で、戻るは今までどおり */
export function startOf(target: SettingsTarget | null | undefined): SettingsStart {
  const base: SettingsStart = { sheet: null, budgetPage: null, categories: null, inputPage: null, scrollTo: null, direct: target != null };
  if (!target) return base;
  switch (target.page) {
    case "data":
      return { ...base, scrollTo: "data" };
    case "payday":
      return { ...base, sheet: "payday" };
    case "defenseFund":
      return { ...base, sheet: "fund" };
    case "budgetRule":
      return { ...base, budgetPage: "rule" };
    case "dayTypeCalendar":
      return { ...base, budgetPage: "calendar" };
    case "targets":
      return { ...base, budgetPage: "targets" };
    case "categories": {
      const { page: _page, ...rest } = target;
      void _page;
      return { ...base, categories: rest };
    }
    case "recurring":
      return { ...base, inputPage: { page: "recurring", ...(target.recurringId ? { recurringId: target.recurringId } : {}) } };
    case "favorites":
      return { ...base, inputPage: { page: "favorites" } };
    case "tags":
      return { ...base, inputPage: { page: "tags" } };
    case "payroll":
      return { ...base, inputPage: { page: "payroll", ...(target.payrollId ? { payrollId: target.payrollId } : {}), ...(target.newTemplate ? { newTemplate: true } : {}) } };
  }
}
