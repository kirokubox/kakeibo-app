import type { ReactNode } from "react";
import { Icon } from "./Icon";
import type { DateRange } from "./periodLogic";

export interface TopHandlers {
  onSearch: () => void;
  /** よく使う入力を選んで入力画面へ。range は表示中の期間（外の日付で保存したら、保存した日を知らせる） */
  onFavorites: (range?: DateRange) => void;
  onSettings: () => void;
}

/** 主要タブの右上：検索・よく使う入力・（その画面だけの操作）・設定。どのタブでも設定が右端 */
export function TopActions({ top, range, children }: { top: TopHandlers; range?: DateRange; children?: ReactNode }) {
  return (
    <>
      <button type="button" className="icon-btn" aria-label="検索" onClick={top.onSearch}>
        <Icon name="search" size={22} />
      </button>
      <button type="button" className="icon-btn" aria-label="よく使う入力" title="よく使う入力" onClick={() => top.onFavorites(range)}>
        <Icon name="star" size={22} />
      </button>
      {children}
      <button type="button" className="icon-btn" aria-label="設定" onClick={top.onSettings}>
        <Icon name="settings" size={22} />
      </button>
    </>
  );
}
