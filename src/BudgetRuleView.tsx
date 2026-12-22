import { useMemo, useState } from "react";
import { budgetOverspend, changeStartDate, changeStartText, currentMonthSpan, isManualBudget, resolvePlans, upcomingBudgetPlan, upcomingBudgetText, withoutUpcomingPlans } from "./budgetLogic";
import type { BudgetChangeStart } from "./budgetLogic";
import { useBudgetBundle } from "./budgetStore";
import { cycleSequence, defaultByWeekday, defaultDayTypes, OFF_TYPE_ID, ruleAt, WORK_TYPE_ID, withPlan } from "./dayBudgetLogic";
import { addDays, isLocalDate } from "./dateUtils";
import { weekStartOf } from "./periodLogic";
import { Icon } from "./Icon";
import { formatYen } from "./money";
import { YenInput } from "./YenInput";
import { WeekSurplusCard } from "./WeekSurplusCard";
import type { BudgetPlanEntry, BudgetRule, DayType, Settings } from "./types";

type Method = "none" | "auto" | "monthTotal" | "perDay" | "dayTypes";
type PatternKind = "weekday" | "cycle";

const METHODS: Array<{ value: Method; label: string; description: string }> = [
  { value: "auto", label: "自動（使える額から）", description: "使える額から、週と月の予算を自動で決めます" },
  { value: "monthTotal", label: "区切りの合計", description: "区切り（月）の合計を決めます。日の額は合計を日数で割って決まります" },
  { value: "perDay", label: "1日の額", description: "毎日同じ額です。週の予算は、その額×日数になります" },
  { value: "dayTypes", label: "日の種類ごと", description: "仕事日・休日など、日の種類ごとに額を決めます" },
  { value: "none", label: "使わない", description: "使った額を表示します" },
];
const WEEKDAY_NAMES = ["月", "火", "水", "木", "金", "土", "日"];

interface Props {
  settings: Settings;
  today: string;
  onSave: (next: Settings) => Promise<void>;
  onBack: () => void;
  showToast: (message: string, ms?: number) => void;
  /** 分類の目安の一覧を開く（v1.9.0。目安が1つも無いときの入口。ホームには空のカードを出さない） */
  onOpenTargets?: () => void;
}

/** 数を増やす・減らす（日数など） */
function Stepper({ value, min, max, label, onChange }: { value: number; min: number; max: number; label: string; onChange: (v: number) => void }) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" className="secondary-btn" aria-label={`${label}を減らす`} disabled={value <= min} onClick={() => onChange(value - 1)}>
        −
      </button>
      <span className="stepper-value">{value}日</span>
      <button type="button" className="secondary-btn" aria-label={`${label}を増やす`} disabled={value >= max} onClick={() => onChange(value + 1)}>
        ＋
      </button>
    </div>
  );
}

/** いまの決め方（今日に効いているもの）から、フォームの初期値を作る */
function initialForm(settings: Settings, today: string) {
  const rule = isManualBudget(settings) ? ruleAt(resolvePlans(settings), today) : null;
  const types = rule?.kind === "dayTypes" ? rule.types.map((t) => ({ ...t })) : defaultDayTypes();
  const pattern = rule?.kind === "dayTypes" ? rule.pattern : null;
  const seq = pattern?.kind === "cycle" ? pattern.sequence : [];
  return {
    method: (settings.budgetMode === "none" ? "none" : !rule ? "auto" : rule.kind) as Method,
    total: rule?.kind === "monthTotal" ? rule.amount : (null as number | null),
    perDay: rule?.kind === "perDay" ? rule.amount : (null as number | null),
    types,
    patternKind: (pattern?.kind ?? "weekday") as PatternKind,
    byWeekday: pattern?.kind === "weekday" ? [...pattern.byWeekday] : defaultByWeekday(),
    holidayOff: pattern?.kind === "weekday" ? pattern.holidayType !== undefined : true,
    workDays: pattern?.kind === "cycle" ? Math.max(1, seq.filter((id) => id === WORK_TYPE_ID).length) : 4,
    offDays: pattern?.kind === "cycle" ? Math.max(1, seq.filter((id) => id === OFF_TYPE_ID).length) : 2,
    cycleStart: pattern?.kind === "cycle" ? pattern.start : today,
  };
}

/** 予算の決め方を決める画面（設定の「給料日と予算」から）。自動／区切りの合計／1日の額／日の種類ごと */
export function BudgetRuleView({ settings, today, onSave, onBack, showToast, onOpenTargets }: Props) {
  const init = useMemo(() => initialForm(settings, today), [settings, today]);
  const [method, setMethod] = useState<Method>(init.method);
  const [total, setTotal] = useState<number | null>(init.total);
  const [perDay, setPerDay] = useState<number | null>(init.perDay);
  const [types, setTypes] = useState<DayType[]>(init.types);
  const [patternKind, setPatternKind] = useState<PatternKind>(init.patternKind);
  const [byWeekday, setByWeekday] = useState<string[]>(init.byWeekday);
  const [holidayOff, setHolidayOff] = useState(init.holidayOff);
  const [workDays, setWorkDays] = useState(init.workDays);
  const [offDays, setOffDays] = useState(init.offDays);
  const [cycleStart, setCycleStart] = useState(init.cycleStart);
  const [when, setWhen] = useState<BudgetChangeStart>("month");
  const [busy, setBusy] = useState(false);
  const { bundle, reload } = useBudgetBundle(0);

  // すでに自分で決めているか。はじめて（自動から切り替える・まだ決めていない）なら、今の区切りの始まりから効かせる
  const already = isManualBudget(settings);

  const typeById = new Map(types.map((t) => [t.id, t]));
  const [work, off] = [typeById.get(WORK_TYPE_ID), typeById.get(OFF_TYPE_ID)];

  const rule: BudgetRule | null = useMemo(() => {
    if (method === "monthTotal") return total !== null && total >= 1 ? { kind: "monthTotal", amount: total } : null;
    if (method === "perDay") return perDay !== null && perDay >= 1 ? { kind: "perDay", amount: perDay } : null;
    if (method === "dayTypes") {
      if (types.some((t) => t.name.trim() === "") || !types.some((t) => t.amount > 0)) return null;
      const cleaned = types.map((t) => ({ ...t, name: t.name.trim() }));
      if (patternKind === "weekday") return { kind: "dayTypes", types: cleaned, pattern: { kind: "weekday", byWeekday, ...(holidayOff ? { holidayType: OFF_TYPE_ID } : {}) } };
      if (!isLocalDate(cycleStart)) return null;
      return { kind: "dayTypes", types: cleaned, pattern: { kind: "cycle", start: cycleStart, sequence: cycleSequence(workDays, offDays) } };
    }
    return null;
  }, [method, total, perDay, types, patternKind, byWeekday, holidayOff, workDays, offDays, cycleStart]);

  /** 保存したときに足す項目（いつから効くか） */
  const entry: BudgetPlanEntry | null = useMemo(() => {
    if (!rule) return null;
    const from = !already ? currentMonthSpan(settings, today).start : changeStartDate(when, settings, today);
    return { from, rule };
  }, [rule, already, when, settings, today]);

  // 手持ちの plans（旧設定の月の予算も含む）に足す
  const basePlans = already ? resolvePlans(settings) : (settings.budgetPlans ?? []);
  const overspend = useMemo(() => {
    if (!entry || !bundle) return null;
    if (already && when === "month") return null;
    return budgetOverspend(bundle, settings, withPlan(basePlans, entry), today);
    // basePlans は settings から決まる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry, bundle, settings, today, already, when]);

  const save = async () => {
    setBusy(true);
    try {
      const resume = settings.budgetMode === "none" ? { yutoriResumeFrom: addDays(weekStartOf(today, settings.weekStart), 7) } : {};
      if (method === "none") {
        await onSave({ ...settings, budgetMode: "none" });
        showToast("予算を使わない設定にしました");
      } else if (method === "auto") {
        await onSave({ ...settings, ...resume, budgetMode: "auto" });
        showToast("今の区切りの予算を、自動の計算に戻します", 5000);
      } else if (entry) {
        await onSave({ ...settings, ...resume, budgetMode: "manual", budgetPlans: withPlan(basePlans, entry) });
        showToast(!already ? "今の区切りから、この予算で数えます" : when === "today" ? "今日から、この予算で数えます" : `${changeStartText(entry.from, settings, today)}から、この予算で数えます`, 5000);
      }
      onBack();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
      setBusy(false);
    }
  };

  // v2.1.0：予約した変更（次の区切りからの決め方）。画面の上に帯で出し、取り消せる
  const upcoming = upcomingBudgetPlan(settings, today);
  const cancelUpcoming = async () => {
    setBusy(true);
    try {
      await onSave({ ...settings, budgetPlans: withoutUpcomingPlans(settings, today) });
      showToast("予約した変更を取り消しました", 5000);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "取り消せませんでした");
    } finally {
      setBusy(false);
    }
  };

  const unchangedAuto = method === "auto" && settings.budgetMode !== "none" && !isManualBudget(settings);
  const canSave = !busy && (method === "none" ? settings.budgetMode !== "none" : method === "auto" ? !unchangedAuto : entry !== null);
  const setType = (id: string, patch: Partial<DayType>) => setTypes((list) => list.map((t) => (t.id === id ? { ...t, ...patch } : t)));

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={onBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">予算の決め方</h1>
      </header>
      <main className="content">
        {upcoming && (
          <div className="payroll-note upcoming-plan" role="status">
            <span>{upcomingBudgetText(upcoming, settings, today)}。下は今の決め方です。</span>
            <button type="button" className="text-btn" disabled={busy} onClick={() => void cancelUpcoming()}>
              取り消す
            </button>
          </div>
        )}
        <section className="card settings-group">
          <h2>決め方</h2>
          <ul className="choice-list" aria-label="予算の決め方">
            {METHODS.map((m) => (
              <li key={m.value}>
                <button type="button" className={`choice${m.value === method ? " selected" : ""}`} aria-pressed={m.value === method} onClick={() => setMethod(m.value)}>
                  <span className="choice-text">
                    <span className="choice-label">{m.label}</span>
                    <span className="choice-desc">{m.description}</span>
                  </span>
                  {m.value === method && <Icon name="check" size={20} />}
                </button>
              </li>
            ))}
          </ul>
        </section>

        {method === "monthTotal" && (
          <section className="card">
            <div className="field">
              <span className="field-label">区切りの合計</span>
              <YenInput value={total} onChange={setTotal} ariaLabel="区切りの合計" />
              <p className="field-hint">使った額は日々の支出（変動費の分類の支出のうち、目的別のお金から払った分と立替分を除いたもの）を数えます。固定費の分類（家賃・税金・保険など）と給料明細の控除は入りません。</p>
            </div>
          </section>
        )}
        {method === "perDay" && (
          <section className="card">
            <div className="field">
              <span className="field-label">1日の額</span>
              <YenInput value={perDay} onChange={setPerDay} ariaLabel="1日の額" />
              <p className="field-hint">週の予算は、この額×日数になります。使った額は日々の支出（目的別のお金から払った分を除いた変動費）を数えます。</p>
            </div>
          </section>
        )}
        {method === "dayTypes" && (
          <>
            <section className="card">
              <h2>日の種類と額</h2>
              {types.map((t) => (
                <div key={t.id} className="pair-row day-type-field">
                  <div className="field pair-grow"><span className="field-label">名前</span><input className="text-input" aria-label="日の種類の名前" maxLength={8} value={t.name} onChange={(e) => setType(t.id, { name: e.target.value })} /></div>
                  <div className="field pair-amount"><span className="field-label">額</span><YenInput value={t.amount} onChange={(v) => setType(t.id, { amount: v ?? 0 })} ariaLabel={`${t.name}の額`} /></div>
                </div>
              ))}
              <p className="field-hint">額は1日あたりです。0円の種類があってもかまいません。</p>
            </section>
            <section className="card">
              <h2>日の種類の決め方</h2>
              <div className="segmented" role="tablist" aria-label="日の種類の決め方">
                {(["weekday", "cycle"] as const).map((k) => (
                  <button key={k} type="button" role="tab" aria-selected={patternKind === k} className={`seg${patternKind === k ? " on" : ""}`} onClick={() => setPatternKind(k)}>
                    {k === "weekday" ? "曜日で決める" : "周期で決める"}
                  </button>
                ))}
              </div>
              {patternKind === "weekday" ? (
                <>
                  <div className="weekday-grid" role="group" aria-label="曜日ごとの日の種類">
                    {WEEKDAY_NAMES.map((name, i) => (
                      <button
                        key={name}
                        type="button"
                        className={`weekday-btn${byWeekday[i] === OFF_TYPE_ID ? " off" : ""}`}
                        onClick={() => setByWeekday((list) => list.map((id, j) => (j === i ? (id === OFF_TYPE_ID ? WORK_TYPE_ID : OFF_TYPE_ID) : id)))}
                      >
                        <span>{name}</span>
                        <span className="weekday-type">{typeById.get(byWeekday[i])?.name ?? ""}</span>
                      </button>
                    ))}
                  </div>
                  <label className="check">
                    <input type="checkbox" checked={holidayOff} onChange={(e) => setHolidayOff(e.target.checked)} />
                    祝日は{off?.name ?? "休日"}にする
                  </label>
                  <p className="field-hint">曜日を押すと、{work?.name ?? "仕事日"}と{off?.name ?? "休日"}が入れ替わります。</p>
                </>
              ) : (
                <>
                  <div className="field">
                    <span className="field-label">{work?.name ?? "仕事日"}</span>
                    <Stepper value={workDays} min={1} max={14} label={work?.name ?? "仕事日"} onChange={setWorkDays} />
                  </div>
                  <div className="field">
                    <span className="field-label">{off?.name ?? "休日"}</span>
                    <Stepper value={offDays} min={1} max={14} label={off?.name ?? "休日"} onChange={setOffDays} />
                  </div>
                  <div className="field">
                    <label className="field-label" htmlFor="cycle-start">始まりの日（{work?.name ?? "仕事日"}の1日目）</label>
                    <input id="cycle-start" className="text-input" type="date" value={cycleStart} onChange={(e) => setCycleStart(e.target.value)} />
                  </div>
                  <p className="field-hint">例：{work?.name ?? "仕事日"}4日・{off?.name ?? "休日"}2日なら「4勤2休」です。始まりの日より前の日も、同じ周期で数えます。</p>
                </>
              )}
            </section>
          </>
        )}

        {already && method !== "auto" && (
          <section className="card">
            <h2>いつから変えますか</h2>
            <div className="segmented" role="tablist" aria-label="いつから">
              {(["today", "week", "month"] as const).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={when === k} className={`seg${when === k ? " on" : ""}`} onClick={() => setWhen(k)}>
                  {k === "today" ? "今日から" : k === "week" ? "来週から" : "来月から"}
                </button>
              ))}
            </div>
            <p className="field-hint">{when === "today" ? "今日" : changeStartText(changeStartDate(when, settings, today), settings, today)}から変えます。変える日より前の予算の記録は変わりません。{upcoming ? "予約している変更は、保存するとこの内容に置き換わります。" : ""}</p>
          </section>
        )}
        {!already && method !== "auto" && <p className="settings-foot">今の区切りの始まりから、この予算で数えます。</p>}
        {overspend && (
          <p className="notice warning" role="status">
            この予算は、今の使える額を{formatYen(overspend.total - overspend.usable)}こえています。今の使える額で収まる1日の額は{formatYen(overspend.fitPerDay)}です。（保存はできます）
          </p>
        )}
        {method === "auto" && !unchangedAuto && <p className="settings-foot">自動に戻すと、今の区切りの予算を自動の計算に入れ替えます。これまでの日の額の記録は残ります。</p>}

        {bundle && settings.budgetMode !== "none" && method !== "none" && (
          <WeekSurplusCard settings={settings} reserves={bundle.reserves} today={today} onSave={onSave} onAdded={reload} showToast={showToast} />
        )}

        {onOpenTargets && (
          <button type="button" className="link-row" onClick={onOpenTargets}>
            <span>分類の目安</span>
            <span className="link-row-value">
              <Icon name="chevron-right" size={18} />
            </span>
          </button>
        )}

        <div className="actions save-band">
          <button type="button" className="primary-btn" disabled={!canSave} onClick={() => void save()}>
            保存
          </button>
        </div>
      </main>
    </>
  );
}
