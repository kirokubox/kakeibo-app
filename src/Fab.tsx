import { Icon } from "./Icon";

/** 右下の＋ボタン（入力画面を開く） */
export function Fab({ onClick, label = "入力する", low = false }: { onClick: () => void; label?: string; /** 下のタブが無い画面 */ low?: boolean }) {
  return (
    <button type="button" className={`fab${low ? " low" : ""}`} aria-label={label} onClick={onClick}>
      <Icon name="plus" size={28} />
    </button>
  );
}
