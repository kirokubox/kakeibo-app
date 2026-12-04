import { ChoiceSheet } from "./BottomSheet";
import { formatMonthDayWeekday } from "./dateUtils";
import { formatYen } from "./money";
import type { DayType } from "./types";

const RESET = "__reset";

interface Props {
  date: string;
  info: { types: DayType[]; typeId: string | null; overridden: boolean };
  /** 選んだ日の種類（元に戻すときは null） */
  onPick: (typeId: string | null) => void;
  onClose: () => void;
}

/** その日の日の種類を付け替えるシート（シフト・有休・休日出勤など）。ホームの棒と、日の種類のカレンダーで使う */
export function DayTypeSheet({ date, info, onPick, onClose }: Props) {
  return (
    <ChoiceSheet
      title={`${formatMonthDayWeekday(date)}は`}
      options={[
        ...info.types.map((t) => ({ value: t.id, label: t.name, description: `日の額 ${formatYen(t.amount)}` })),
        ...(info.overridden ? [{ value: RESET, label: "元に戻す", description: "決め方どおりの種類にします" }] : []),
      ]}
      value={info.typeId}
      onSelect={(v) => onPick(v === RESET ? null : v)}
      onClose={onClose}
    />
  );
}
