import { BottomSheet } from "./BottomSheet";
import { formatMonthDayWeekday } from "./dateUtils";
import { Icon } from "./Icon";
import { formatYen } from "./money";
import type { DayType } from "./types";

const RESET = "__reset";

interface Props {
  date: string;
  info: { types: DayType[]; typeId: string | null; overridden: boolean };
  /** 選んだ日の種類（元に戻すときは null） */
  onPick: (typeId: string | null) => void;
  onClose: () => void;
  /** 日の種類の名前・額を直す設定（予算の決め方）を開く。渡さなければ出さない（v1.9.0） */
  onEdit?: () => void;
}

/** その日の日の種類を付け替えるシート（シフト・有休・休日出勤など）。ホームの棒と、日の種類のカレンダーで使う */
export function DayTypeSheet({ date, info, onPick, onClose, onEdit }: Props) {
  const options = [
    ...info.types.map((t) => ({ value: t.id, label: t.name, description: `日の額 ${formatYen(t.amount)}` })),
    ...(info.overridden ? [{ value: RESET, label: "自動に戻す", description: "決め方に合わせる" }] : []),
  ];
  return (
    <BottomSheet title={`${formatMonthDayWeekday(date)}は`} onClose={onClose}>
      <ul className="choice-list">
        {options.map((o) => (
          <li key={o.value}>
            <button
              type="button"
              className={`choice${o.value === info.typeId ? " selected" : ""}`}
              aria-pressed={o.value === info.typeId}
              onClick={() => {
                onPick(o.value === RESET ? null : o.value);
                onClose();
              }}
            >
              <span className="choice-text">
                <span className="choice-label">{o.label}</span>
                <span className="choice-desc">{o.description}</span>
              </span>
              {o.value === info.typeId && <Icon name="check" size={20} />}
            </button>
          </li>
        ))}
        {onEdit && (
          <li>
            <button type="button" className="choice" onClick={onEdit}>
              <span className="choice-label">日の種類を編集</span>
            </button>
          </li>
        )}
      </ul>
    </BottomSheet>
  );
}
