import { useState } from "react";
import { InfoNote } from "./InfoNote";
import type { ReactNode } from "react";
import { ConfirmSheet } from "./BottomSheet";
import type { BudgetFigure, CategoryTargetRow } from "./budgetLogic";
import { KebabMenu } from "./KebabMenu";
import { formatYen } from "./money";
import { Phrase } from "./Phrase";
import { Yen } from "./Yen";
import { periodLabel } from "./outlookLogic";
import { OFF_TYPE_ID } from "./dayBudgetLogic";
import { weekdayShort } from "./periodLogic";
import type { HomeMainFigure } from "./types";

interface BarProps {
  bars: Array<{ date: string; amount: number }>;
  today: string;
  /** 自分で決めているとき：棒ごとの日の額（横線で出す） */
  dayAmounts?: number[] | null;
  /** 「日の種類ごと」のとき：棒ごとの日の種類の id（休日の棒を濃くする） */
  dayTypeIds?: Array<string | null> | null;
  /** 棒を押したとき（日の種類の付け替え。日の種類ごとのときだけ） */
  onPickDay?: (date: string) => void;
}

/** 日ごとの使った額の小さな棒(月〜日)。自分で決めているときは日の額の線、日の種類ごとのときは休日の棒を濃く */
function DayBars({ bars, today, dayAmounts, dayTypeIds, onPickDay }: BarProps) {
  const max = Math.max(1, ...bars.map((b) => b.amount), ...(dayAmounts ?? []));
  const typed = !!dayTypeIds && !!onPickDay;
  return (
    <div className={`bars home-bars${typed ? " typed" : ""}`} aria-label="日ごとの使った額">
      {bars.map((b, i) => {
        const inner = (
          <>
            <span className="bar-amount">{b.amount > 0 ? b.amount.toLocaleString("ja-JP") : ""}</span>
            <span className="bar-track">
              <span className="bar-fill" style={{ height: `${Math.round((b.amount / max) * 100)}%` }} />
              {dayAmounts && dayAmounts[i] > 0 && <span className="bar-line" style={{ bottom: `${Math.round((dayAmounts[i] / max) * 100)}%` }} title={`日の額 ${dayAmounts[i].toLocaleString("ja-JP")}円`} />}
            </span>
            <span className={`bar-day${b.date === today ? " today" : ""}`}>{weekdayShort(b.date)}</span>
          </>
        );
        const cls = `bar-col${dayTypeIds?.[i] === OFF_TYPE_ID ? " holiday" : ""}`;
        return typed ? (
          <button key={b.date} type="button" className={`${cls} bar-btn`} aria-label={`${b.date}の日の種類を切り替える`} onClick={() => onPickDay(b.date)}>
            {inner}
          </button>
        ) : (
          <div key={b.date} className={cls}>
            {inner}
          </div>
        );
      })}
    </div>
  );
}

/** 今月の週ごとの使った額の棒（v0.19.0。今月を選んだとき） */
function WeekBars({ weeks, today }: { weeks: Array<{ start: string; end: string; amount: number }>; today: string }) {
  const max = Math.max(1, ...weeks.map((w) => w.amount));
  return (
    <div className="bars home-bars" aria-label="週ごとの使った額" style={{ gridTemplateColumns: `repeat(${weeks.length}, 1fr)` }}>
      {weeks.map((w) => (
        <div key={w.start} className="bar-col">
          <span className="bar-amount">{w.amount > 0 ? w.amount.toLocaleString("ja-JP") : ""}</span>
          <span className="bar-track">
            <span className="bar-fill" style={{ height: `${Math.round((w.amount / max) * 100)}%` }} />
          </span>
          <span className={`bar-day${w.start <= today && today <= w.end ? " today" : ""}`}>{shortDay(w.start)}〜</span>
        </div>
      ))}
    </div>
  );
}

function shortDay(date: string): string {
  return `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
}

interface Common {
  withoutBudget?: boolean;
  /** 予算を再設定(まだ決まっていなければ決める) */
  onRecalc: () => Promise<void>;
  onOpenPayroll?: () => void;
  /** 自分で決めた月の予算で出しているとき：使い切れる上限（今の自動の計算）を小さく併記する文章 */
  limitText?: string | null;
  /** 自分で決めた月の予算か（メニューの文言が変わる） */
  manual?: boolean;
  /** 予算の決め方（日の額・日の種類）の設定を開く。︙に常に出す（自分で決めているとき・かんたん表示でも。v1.9.0） */
  onOpenRule?: () => void;
  /** 今週・今月の切り替え（あるときは見出しの代わりに出し、期間は下に小さく） */
  switcher?: ReactNode;
  /** 予算の決め方が今日から変わった日だけの1行（v2.1.0。次の日には出さない） */
  changeNote?: string | null;
}

function CardHead({ switcher, label, period, menu }: { switcher?: ReactNode; label: string; period: string; menu: ReactNode }) {
  return switcher ? (
    <>
      <div className="home-card-head">
        {switcher}
        {menu}
      </div>
      <span className="home-period">{period}</span>
    </>
  ) : (
    <div className="home-card-head">
      <span className="home-label">
        {label}（{period}）
      </span>
      {menu}
    </div>
  );
}

/** 決め直しの確認つき︙メニュー。onRecalc が無いとき（自分で決めている・かんたん表示）は「予算の決め方」だけ出す */
function RecalcMenu({ label, onRecalc, onOpenRule }: { label: string; onRecalc?: () => Promise<void>; onOpenRule?: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const items = [
    ...(onRecalc ? [{ label: "予算を再設定", onSelect: () => setAsking(true) }] : []),
    ...(onOpenRule ? [{ label: "予算の決め方", onSelect: onOpenRule }] : []),
  ];
  if (items.length === 0) return null;
  return (
    <>
      <KebabMenu items={items} />
      {asking && onRecalc && (
        <ConfirmSheet
          title={`${label}を決め直しますか`}
          message="今あるデータで、期間のはじめの時点の使える額から計算しなおします。給料明細を遅れて入れたときや、大きな入力漏れを直したときに使います。"
          confirmLabel="再設定"
          busy={busy}
          onConfirm={() => {
            setBusy(true);
            void onRecalc().finally(() => {
              setBusy(false);
              setAsking(false);
            });
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

function Remaining({ remaining, unit }: { remaining: number; unit: string }) {
  return remaining >= 0 ? (
    <span className="home-big">
      {unit}あと {formatYen(remaining)}
    </span>
  ) : (
    <span className="home-big caution">
      <Phrase text={`${unit}の予算を`} /> <Yen value={-remaining} /> <Phrase text="こえています" />
    </span>
  );
}

/** 多かった分類の上位（今週・今月で共通。見た目も同じ） */
function TopCategories({ label, categories }: { label: string; categories: Array<{ id: string | null; name: string; amount: number }> }) {
  if (categories.length === 0) return null;
  return (
    <div className="week-top-categories">
      <span className="home-label">{label}</span>
      <ul>
        {categories.map((category) => (
          <li key={category.id ?? "none"}>
            <span>{category.name}</span>
            <span>{formatYen(category.amount)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

type BarExtras = Pick<BarProps, "dayAmounts" | "dayTypeIds" | "onPickDay">;

const CAPPED_NOTE = "予算より使える額が少ないため、使える額で出しています";

/** 一番大きい数字のカード(今週)。設定 homeMainFigure で「あと◯円」か「使った額」を大きく出す */
export function WeekCard({ week, bars, dayAmounts, dayTypeIds, onPickDay, topCategories, figure, today, hasData, onRecalc, onOpenRule, limitText, manual, switcher, changeNote, withoutBudget = false, simple = false }: Common & BarExtras & { week: BudgetFigure; bars: BarProps["bars"]; topCategories: Array<{ id: string | null; name: string; amount: number }>; figure: HomeMainFigure; today: string; hasData: boolean; /** かんたん表示：予算の決め直しの「…」を出さない */ simple?: boolean }) {
  const budget = week.budget;
  return (
    <section className="card home-card main-card" aria-label="今週">
      <CardHead switcher={switcher} label="今週" period={periodLabel(week.start, week.end)} menu={<RecalcMenu label="今週の予算" onRecalc={!withoutBudget && !simple && !manual ? onRecalc : undefined} onOpenRule={onOpenRule} />} />
      {withoutBudget ? (
        <>
          <span className="home-big">今週使った額 {formatYen(week.spent)}</span>
          <DayBars bars={bars} today={today} />
          <TopCategories label="今週多かったもの" categories={topCategories} />
        </>
      ) : week.remaining === null || budget === null ? (
        !hasData ? (
          <span className="home-hint">明細を入れると、今週の予算が決まります</span>
        ) : week.waiting ? (
          <>
            <span className="home-hint">給料明細を入力すると今週の予算が決まります</span>
            <div>
              <button type="button" className="secondary-btn" onClick={() => void onRecalc()}>
                予算を設定
              </button>
            </div>
          </>
        ) : (
          <span className="home-hint">今週の予算を計算しています…</span>
        )
      ) : (
        <>
          {figure === "remaining" ? (
            <>
              <Remaining remaining={week.remaining} unit="今週" />
              <span className="home-sub">
                <span>今週使った額 {formatYen(week.spent)}</span>
                <span>予算 {formatYen(budget)}</span>
              </span>
            </>
          ) : (
            <>
              <span className="home-big">今週使った額 {formatYen(week.spent)}</span>
              <span className="home-sub">
                <span>{week.remaining >= 0 ? `あと ${formatYen(week.remaining)}` : `${formatYen(-week.remaining)} こえています`}</span>
                <span>予算 {formatYen(budget)}</span>
              </span>
            </>
          )}
          {changeNote && <span className="home-change">{changeNote}</span>}
          <DayBars bars={bars} today={today} dayAmounts={dayAmounts} dayTypeIds={dayTypeIds} onPickDay={onPickDay} />
          <TopCategories label="今週多かったもの" categories={topCategories} />
          <InfoNote label="数え方">
            使った額は日々の支出です（目的別のお金から払った分と立替分は入りません）。明細の日付で数え、今週内の先の日付は今週に入り、来週以降は入りません。
            {dayAmounts && (dayTypeIds ? "棒の横線は日の額、濃い棒は休日です。棒を押すと、その日の種類を切り替えられます。" : "棒の横線は日の額です。")}
          </InfoNote>
          {week.capped ? <span className="home-limit">{CAPPED_NOTE}</span> : limitText && <span className="home-limit">{limitText}</span>}
        </>
      )}
    </section>
  );
}

/** 今月の予算のカード */
export function MonthCard({ month, hasData, onRecalc, onOpenRule, onOpenPayroll, onOpenSurplus, limitText, manual, switcher, changeNote, today, withoutBudget = false }: Common & { /** 週の余りの行き先の詳細を開く（「◯◯から使った額」の行から） */ onOpenSurplus?: () => void; month: BudgetFigure & { weeks?: Array<{ start: string; end: string; amount: number }>; topCategories?: Array<{ id: string | null; name: string; amount: number }>; surplusSpent?: { name: string; amount: number } | null }; hasData: boolean; today: string }) {
  const budget = month.budget;
  return (
    <section className={`card home-card${switcher ? " main-card" : ""}`} aria-label={withoutBudget ? "今月" : "今月の予算"}>
      <CardHead switcher={switcher} label={withoutBudget ? "今月" : "今月の予算"} period={periodLabel(month.start, month.end)} menu={<RecalcMenu label="今月の予算" onRecalc={!withoutBudget && !manual ? onRecalc : undefined} onOpenRule={onOpenRule} />} />
      {withoutBudget ? (
        <>
          <span className="home-big">今月使った額 {formatYen(month.spent)}</span>
          {month.weeks && month.weeks.length > 0 && <WeekBars weeks={month.weeks} today={today} />}
          <TopCategories label="今月多かったもの" categories={month.topCategories ?? []} />
        </>
      ) : month.remaining === null || budget === null ? (
        !hasData ? (
          <span className="home-hint">明細を入れると、今月の予算が決まります</span>
        ) : month.waiting ? (
          <>
            <span className="home-hint">給料明細を入力すると今月の予算が決まります</span>
            <div className="home-actions">
              {onOpenPayroll && (
                <button type="button" className="primary-btn" onClick={onOpenPayroll}>
                  給料明細を入力
                </button>
              )}
              <button type="button" className="secondary-btn" onClick={() => void onRecalc()}>
                予算を設定
              </button>
            </div>
          </>
        ) : (
          <span className="home-hint">今月の予算を計算しています…</span>
        )
      ) : (
        <>
          <Remaining remaining={month.remaining} unit="今月" />
          <span className="home-sub">
            <span>使った額 {formatYen(month.spent)}</span>
            <span>予算 {formatYen(budget)}</span>
          </span>
          {changeNote && <span className="home-change">{changeNote}</span>}
          {month.surplusSpent && month.surplusSpent.amount > 0 && (
            <span className="home-sub">
              {onOpenSurplus ? (
                <button type="button" className="link-btn" onClick={onOpenSurplus}>
                  「{month.surplusSpent.name}」から使った額 {formatYen(month.surplusSpent.amount)} ›
                </button>
              ) : (
                <span>「{month.surplusSpent.name}」から使った額 {formatYen(month.surplusSpent.amount)}</span>
              )}
            </span>
          )}
          {month.weeks && month.weeks.length > 0 && <WeekBars weeks={month.weeks} today={today} />}
          {month.topCategories && <TopCategories label="今月多かったもの" categories={month.topCategories} />}
          {month.capped ? <span className="home-limit">{CAPPED_NOTE}</span> : limitText && <span className="home-limit">{limitText}</span>}
        </>
      )}
    </section>
  );
}

const TARGET_ROWS_SHOWN = 4;

/** 分類の目安のカード（v1.6.0）：目安を入れた分類だけ、1行ずつ「名前　使った額／目安」と細いバー。4行を超えたら「すべて ›」でたたむ。無ければ何も出さない */
export function TargetCard({ targets, start, end, onEdit }: { targets: CategoryTargetRow[]; start: string; end: string; /** 目安の一覧を開く（見出しの右の「編集」） */ onEdit?: () => void }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string[]>([]);
  if (targets.length === 0) return null;
  const shown = all ? targets : targets.slice(0, TARGET_ROWS_SHOWN);
  return (
    <section className="card home-card" aria-label="分類の目安">
      <div className="home-card-head">
        <span className="home-label">分類の目安（{periodLabel(start, end)}）</span>
        <span className="target-head-actions">
          {targets.length > TARGET_ROWS_SHOWN && <button type="button" className="link-btn target-more" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? "たたむ" : "すべて ›"}</button>}
          {onEdit && <button type="button" className="link-btn target-more" onClick={onEdit}>編集</button>}
        </span>
      </div>
      <ul className="target-list">
        {shown.map((t) => (
          <li key={t.id} className={t.spent > t.target ? "over" : ""}>
            <button type="button" className="target-line target-row" disabled={!t.children?.length} aria-expanded={t.children?.length ? open.includes(t.id) : undefined} onClick={() => setOpen((v) => v.includes(t.id) ? v.filter((id) => id !== t.id) : [...v, t.id])}>
              <span className="target-name">{t.name}</span>
              <span className="target-amount">
                {formatYen(t.spent)}／{formatYen(t.target)}{t.summed && <small> 合計</small>}
              </span>
            </button>
            <span className="target-track" role="img" aria-label={`${t.name}：目安の${Math.round((t.spent / t.target) * 100)}%`}>
              <span className="target-fill" style={{ width: `${Math.min(100, (t.spent / t.target) * 100)}%` }} />
            </span>
            {t.children && open.includes(t.id) && <ul className="target-list target-children">{t.children.map((c) => <li key={c.id} className={c.spent > c.target ? "over" : ""}><span className="target-line"><span className="target-name">{c.name}</span><span className="target-amount">{formatYen(c.spent)}／{formatYen(c.target)}</span></span><span className="target-track"><span className="target-fill" style={{ width: `${Math.min(100, c.spent / c.target * 100)}%` }} /></span></li>)}</ul>}
          </li>
        ))}
      </ul>
      <InfoNote label="目安とは">
        予算は、日々のお金のペースを守るための目標です。目安は、分類ごとに「このくらい使っているな」を見るための目印で、上限ではありません。目的別のお金から払った分も、その分類に数えます。
      </InfoNote>
    </section>
  );
}

/**
 * ホームの予算のカード（v0.19.0）：「今週｜今月」を切り替える1枚。開くたびに今週（本人 2026-11-25「いつも今週がいいな」）。
 * かんたん表示では切り替えを出さず、今週だけ。
 */
export function BudgetSwitchCard(props: {
  week: Parameters<typeof WeekCard>[0];
  month: Parameters<typeof MonthCard>[0] | null;
}) {
  const [which, setWhich] = useState<"week" | "month">("week");
  if (!props.month) return <WeekCard {...props.week} />;
  const switcher = (
    <div className="segmented budget-switch" role="tablist" aria-label={props.week.withoutBudget ? "支出の期間" : "予算の期間"}>
      {(["week", "month"] as const).map((k) => (
        <button key={k} type="button" role="tab" aria-selected={which === k} className={`seg${which === k ? " on" : ""}`} onClick={() => setWhich(k)}>
          {k === "week" ? "今週" : "今月"}
        </button>
      ))}
    </div>
  );
  return which === "week" ? <WeekCard {...props.week} switcher={switcher} /> : <MonthCard {...props.month} switcher={switcher} />;
}
