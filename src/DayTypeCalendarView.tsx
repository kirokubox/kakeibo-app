import { useState } from "react";
import { dayTypeInfo, overridesAfterPick } from "./budgetLogic";
import { CalendarMonth } from "./CalendarMonth";
import { DayTypeSheet } from "./DayTypeSheet";
import { OFF_TYPE_ID } from "./dayBudgetLogic";
import { addMonths } from "./dateUtils";
import { Icon } from "./Icon";
import { calendarCells, monthTitle } from "./periodLogic";
import type { Settings } from "./types";

interface Props {
  settings: Settings;
  today: string;
  /** 設定を保存する（日の種類の付け替えはすぐ効く） */
  onSettingsChange: (next: Settings) => Promise<void>;
  onBack: () => void;
  showToast: (message: string) => void;
}

/** 日の種類のカレンダー：日を押すと、その日の種類（仕事日・休日など）を切り替える。付け替えた日には目印が付く */
export function DayTypeCalendarView({ settings, today, onSettingsChange, onBack, showToast }: Props) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [pick, setPick] = useState<string | null>(null);
  const cells = calendarCells(month, [], undefined, settings.weekStart);
  const pickInfo = pick ? dayTypeInfo(settings, pick) : null;

  const save = async (date: string, typeId: string | null) => {
    try {
      await onSettingsChange({ ...settings, dayTypeOverrides: overridesAfterPick(settings, date, typeId) });
      showToast(typeId === null ? "元に戻しました" : "付け替えました");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
    }
  };

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={onBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">日の種類のカレンダー</h1>
      </header>
      <main className="content">
        <p className="settings-foot">日を押すと、その日の種類を付け替えられます（シフト・有休・休日出勤など）。すぐ効きます。●は付け替えた日です。</p>
        <section className="card calendar-card">
          <div className="day-cal-nav">
            <button type="button" className="icon-btn" aria-label="前の月" onClick={() => setMonth((m) => addMonths(m, -1))}>
              <Icon name="chevron-left" size={22} />
            </button>
            <span className="day-cal-title">{monthTitle(month)}</span>
            <button type="button" className="icon-btn" aria-label="次の月" onClick={() => setMonth((m) => addMonths(m, 1))}>
              <Icon name="chevron-right" size={22} />
            </button>
          </div>
          <CalendarMonth
            cells={cells}
            weekStart={settings.weekStart}
            today={today}
            selected=""
            onSelect={(date) => {
              if (dayTypeInfo(settings, date)) setPick(date);
            }}
            renderExtra={(c) => {
              const info = dayTypeInfo(settings, c.date);
              if (!info) return null;
              const name = info.types.find((t) => t.id === info.typeId)?.name ?? "";
              return (
                <span className={`cal-type${info.typeId === OFF_TYPE_ID ? " off" : ""}`}>
                  {name}
                  {info.overridden && <span className="cal-dot" aria-label="付け替え済み">●</span>}
                </span>
              );
            }}
          />
        </section>
      </main>
      {pick && pickInfo && (
        <DayTypeSheet
          date={pick}
          info={pickInfo}
          onPick={(id) => void save(pick, id)}
          onClose={() => setPick(null)}
        />
      )}
    </>
  );
}
