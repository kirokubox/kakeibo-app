import { BottomSheet } from "./BottomSheet";
import { Icon } from "./Icon";
import { Yen } from "./Yen";
import type { ReserveMove } from "./types";
import type { Id, Reserve } from "./types";
import { balanceOf, RESERVE_LABEL, reservePickerGroups } from "./reserveLogic";

interface Props {
  reserves: Reserve[];
  moves: readonly ReserveMove[];
  selected: Id | null;
  /** 編集中の支出の「使った」は無かったことにして残高を出す */
  excludeTxId?: Id;
  onPick: (id: Id | null) => void;
  onClose: () => void;
  /** 「＋ 目的別のお金を追加」（選ぶ場所から作れるようにする）。渡さなければ出さない */
  onAdd?: () => void;
}

/** 支出の入力で、どの目的別のお金から払うかを選ぶシート */
export function ReservePicker({ reserves, moves, selected, excludeTxId, onPick, onClose, onAdd }: Props) {
  const groups = reservePickerGroups(reserves, moves, selected, excludeTxId);
  const choice = (r: Reserve, empty: boolean) => <li key={r.id}>
    <button type="button" className={`choice${r.id === selected ? " selected" : ""}${empty ? " dim" : ""}`} aria-pressed={r.id === selected} onClick={() => { onPick(r.id); onClose(); }}>
      <span className="choice-text"><span className="choice-label">{r.name}</span>
        <span className="choice-desc">残高 <Yen value={balanceOf(r.id, moves, excludeTxId)} /></span>
        {empty && <span className="choice-desc">こえた分は使える額から出ます</span>}
      </span>
      {r.id === selected && <Icon name="check" size={20} />}
    </button>
  </li>;
  return (
    <BottomSheet title={RESERVE_LABEL} onClose={onClose}>
      <ul className="choice-list">
        {groups.available.map((r) => choice(r, false))}
        {groups.empty.length > 0 && <li className="list-group-title">残高なし</li>}
        {groups.empty.map((r) => choice(r, true))}
        <li>
          <button
            type="button"
            className="choice"
            onClick={() => {
              onPick(null);
              onClose();
            }}
          >
            <span className="choice-label">使わない</span>
          </button>
        </li>
        {onAdd && (
          <li>
            <button type="button" className="choice" onClick={onAdd}>
              <span className="choice-label">＋ {RESERVE_LABEL}を追加</span>
            </button>
          </li>
        )}
      </ul>
    </BottomSheet>
  );
}
