import { useState } from "react";
import { BottomSheet } from "./BottomSheet";
import { formatDateJa } from "./dateUtils";
import { Icon } from "./Icon";
import { addMonths, calendarCells, inRange, monthKeyOf, monthTitle, weekdayHeads } from "./periodLogic";
import type { DateRange } from "./periodLogic";
import type { WeekStart } from "./types";

interface Props {
  /** 表示中の集計の範囲（給料日区切りなら実際の区切り）。この中の日だけ選べる */
  range: DateRange;
  today: string;
  weekStart: WeekStart;
  onPick: (date: string) => void;
  onClose: () => void;
}

/** 今日を含まない集計の＋：どの日の記録かを先に選ぶ。閉じたら何も登録しない */
export function DatePickSheet({ range, today, weekStart, onPick, onClose }: Props) {
  const future = range.start > today;
  const first = monthKeyOf(range.start);
  const last = monthKeyOf(range.end);
  // 今日に近い側の月から開く
  const [month, setMonth] = useState(future ? first : last);
  const move = (n: number) => setMonth((m) => {
    const next = addMonths(m, n);
    return next < first ? first : next > last ? last : next;
  });
  const long = addMonths(first, 12) < last;
  return (
    <BottomSheet title="日付を選ぶ" onClose={onClose} headerAction={
      <button type="button" className="icon-btn" aria-label="閉じる" onClick={onClose}><Icon name="close" size={20} /></button>
    }>
      <button type="button" className="secondary-btn pick-today" onClick={() => onPick(today)}>今日の記録を追加（{formatDateJa(today)}）</button>
      <p className="field-hint">
        {formatDateJa(range.start)}〜{formatDateJa(range.end)}の記録は、下から日付を選びます。
        {future && "今日より先の日付なので「予定」の明細になります。"}
      </p>
      {long && (
        <div className="period-nav">
          <button type="button" className="icon-btn" aria-label="前の年" disabled={month === first} onClick={() => move(-12)}><Icon name="chevron-left" size={22} /></button>
          <span className="period-title">{month.slice(0, 4)}年</span>
          <button type="button" className="icon-btn" aria-label="次の年" disabled={month === last} onClick={() => move(12)}><Icon name="chevron-right" size={22} /></button>
        </div>
      )}
      <div className="period-nav">
        <button type="button" className="icon-btn" aria-label="前の月" disabled={month === first} onClick={() => move(-1)}><Icon name="chevron-left" size={22} /></button>
        <span className="period-title">{monthTitle(month)}</span>
        <button type="button" className="icon-btn" aria-label="次の月" disabled={month === last} onClick={() => move(1)}><Icon name="chevron-right" size={22} /></button>
      </div>
      <div className="pick-cal" role="group" aria-label={monthTitle(month)}>
        {weekdayHeads(weekStart).map((h) => <span key={h} className={`cal-head${h === "土" ? " sat" : h === "日" ? " sun" : ""}`}>{h}</span>)}
        {calendarCells(month, [], undefined, weekStart).map((c) => c.inMonth
          ? <button key={c.date} type="button" className="pick-day" aria-label={formatDateJa(c.date)} disabled={!inRange(c.date, range)} onClick={() => onPick(c.date)}>{Number(c.date.slice(8))}</button>
          : <span key={c.date} />)}
      </div>
    </BottomSheet>
  );
}
