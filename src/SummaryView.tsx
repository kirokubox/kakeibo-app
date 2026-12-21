import { useListState } from "./navigation";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent } from "react";
import type { ReactNode } from "react";
import { AdjustSheet } from "./AdjustSheet";
import { useAllData } from "./allData";
import { BarChart, Legend, LineChart, PieChart, SelectableChart, formatCompact } from "./Charts";
import type { ChartLink } from "./Charts";
import { DatePickSheet } from "./DatePickSheet";
import { categoryContext } from "./entryLogic";
import type { EntryMode } from "./EntryView";
import { Fab } from "./Fab";
import { extraSpace, heldPosition } from "./scrollHold";
import type { HeldView } from "./scrollHold";
import { TopActions } from "./TopActions";
import type { TopHandlers } from "./TopActions";
import type { PieSlice } from "./Charts";
import { formatShortDate } from "./dateUtils";
import { DayGroup } from "./DayGroup";
import { Icon } from "./Icon";
import { KebabMenu } from "./KebabMenu";
import type { SettingsTarget } from "./settingsTarget";
import { formatYen } from "./money";
import { countedExpense, countedIncome, groupByDay, monthTitle, summarize, weekTitle } from "./periodLogic";
import type { DateRange } from "./periodLogic";
import { fixedCategoryIds, isPayrollDeduction } from "./categoryLogic";
import { incomeDestination } from "./destinationLogic";
import type { DestinationBasis } from "./destinationLogic";
import { PREF_DEST_BASIS, readPref, writePref } from "./localPrefs";
import { computeAllocation } from "./reimburseLogic";
import { spendByTx } from "./reserveLogic";
import { SubscriptionView } from "./SubscriptionView";
import { hiddenSummarySections, isSummarySectionVisible, moveSummarySection, summarySectionOrder, SUMMARY_SECTIONS } from "./summarySections";
import {
  PALETTE,
  MONEY_KIND_KEYS,
  MONEY_KIND_LABELS,
  focusDetail,
  focusLabel,
  moneyKindBreakdown,
  followTrendWindow,
  sameRange,
  summaryEntryDate,
  summaryTrendRanges,
  perEntryStats,
  tagSpendBreakdown,
  adjustmentStats,
  assetTrendAt,
  categoryBreakdown,
  comparableBreakdown,
  comparisonRangeLabel,
  categoryDifference,
  categoryTransactions,
  childPalette,
  monthBudgetBars,
  periodAround,
  paydayUsableTrend,
  pieSlices,
  previousComparisonRange,
  shiftSummaryPeriod,
  savingsRate,
  summaryRange,
  switchDay,
  weekBudgetBars,
} from "./summaryLogic";
import type { CategoryBreakdown, CategoryRow, MoneyKind, SpendFocus, SummaryPeriod, SummaryPeriodKind, TagSpendBreakdown, TagSpendRow, TrendWindow } from "./summaryLogic";
import { TagDefsContext } from "./tagStore";
import { activeTags, NO_TAG_COLOR, tagColor } from "./tagLogic";
import { useToast } from "./Toast";
import { TxRow } from "./TxRow";
import type { CategoryKind, Id, Settings, Transaction, WeekStart } from "./types";

interface Props {
  returnToList: { current: (() => void) | null };
  tabBar: ReactNode;
  today: string;
  /** 週の始まり（設定）。集計の「週」に使う */
  weekStart: WeekStart;
  settings: Settings;
  /** 保存・削除などで増える。変わったら読み直す */
  version: number;
  top: TopHandlers;
  onOpenEntry: (mode: EntryMode) => void;
  /** 設定の中の画面を直接開く（分類の編集・目安の一覧。戻ると集計へ戻る。v1.9.0） */
  onOpenSettingsTo: (target: SettingsTarget) => void;
  /** 開いたときに寄せる節（ホームのお知らせ「サブスクを見直す」から。表示する項目でオフでも、そのときは出す） */
  focus?: "subscription" | null;
  onEdit: (tx: Transaction) => void;
  onRecordSubscriptionExpense: (content: string, amount: number) => void;
  onChanged: () => void;
  onSettingsChange: (settings: Settings) => Promise<void>;
}

const KIND_LABELS: Record<SummaryPeriodKind, string> = { week: "週", month: "月", year: "年", custom: "任意" };
const KIND_COLORS: Record<MoneyKind, string> = { variable: "#e0a070", fixed: "#9aa5ab", deduction: "#7d6b91" };
function tagRowColor(r: Pick<TagSpendRow, "colorIndex">): string {
  return r.colorIndex === null ? NO_TAG_COLOR : tagColor({ colorIndex: r.colorIndex });
}
const INCOME = "var(--kb-income)";
const EXPENSE = "var(--kb-expense)";

function monthLabel(m: string): string {
  return `${Number(m.slice(5, 7))}月`;
}

function percent(ratio: number): string {
  const p = ratio * 100;
  return `${p >= 10 || p === 0 ? Math.round(p) : Math.round(p * 10) / 10}%`;
}

interface DrillStep {
  id: Id | null;
  name: string;
}

/** 集計タブ：開閉なしで縦に並べる（キロクカレンダーと同じ考え方） */
export function SummaryView({ returnToList, tabBar, today, weekStart, settings, version, focus = null, top, onOpenEntry, onOpenSettingsTo, onEdit, onRecordSubscriptionExpense, onChanged, onSettingsChange }: Props) {
  const { data, error } = useAllData(version);
  const paydayConfigured = settings.paydayConfigured !== false && settings.payday > 0;
  // 集計の月は設定の「月の始まり」に従う（v4.1.0。集計の画面の切り替えはなくした）
  const paydayBoundary = paydayConfigured && settings.budgetMonthBoundary === "payday" ? settings : undefined;
  // 当期は月・週・年の種類だけ残し、日付は再読込した日のものを使う。
  const [periodKind, rememberKind] = useListState<SummaryPeriod["kind"]>("summaryPeriodKind", "month");
  const [period, setPeriod] = useListState<SummaryPeriod>("SummaryView.SummaryView.period",
    () => ({ ...periodAround(periodKind, today, undefined, weekStart), anchor: today }),
    value => {
      const bounds = summaryRange(value, weekStart, paydayBoundary);
      return value.kind !== "custom" && bounds.start <= today && today <= bounds.end;
    });
  useLayoutEffect(() => { rememberKind(period.kind); }, [period.kind, rememberKind]);
  const [kind, setKind] = useListState<CategoryKind>("SummaryView.SummaryView.kind", "expense");
  const [path, setPathState] = useState<DrillStep[]>([]);
  const [selectedTag, setSelectedTagState] = useState<SpendFocus | null>(null);
  const tagDefs = useContext(TagDefsContext);
  const [showSections, setShowSections] = useState(false);
  const [sectionOrder, setSectionOrder] = useState(() => summarySectionOrder(settings.summarySectionOrder));
  const sectionOrderRef = useRef(sectionOrder);
  const draggedSection = useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  useEffect(() => {
    const next = summarySectionOrder(settings.summarySectionOrder);
    sectionOrderRef.current = next;
    setSectionOrder(next);
  }, [settings.summarySectionOrder]);
  const [assetSel, setAssetSel] = useListState<Id[]>("assetSelection", []);
  const [picking, setPicking] = useState(false);
  const [adjusting, setAdjusting] = useState<Transaction | null>(null);
  const [toast, showToast] = useToast();
  // ホームのお知らせから来たときは、サブスク見直しの節まで寄せる（データを読み込んだあと1回）
  const subscriptionRef = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (focus !== "subscription" || focused.current || !data || !subscriptionRef.current) return;
    focused.current = true;
    subscriptionRef.current.scrollIntoView({ block: "start" });
  }, [focus, data]);

  // 押して開いた画面は上から見せ、戻ったら元の位置へ（3つの画面は同じ main を使い回すので、そのままだと前の位置のまま開く）
  // 位置は押した時点で読む（scroll のイベントは画面が裏にあると遅れて届くので、それには頼らない）
  const mainRef = useRef<HTMLElement>(null);
  const scrollAtTap = useRef(0);
  const savedScrolls = useRef<Array<{ top: number; period: SummaryPeriod }>>([]);
  /** 押した先から戻る位置（期間が同じなら、足りない分の空きも足して元の位置へ） */
  const returnTop = useRef<number | null>(null);
  const depth = (selectedTag ? 1 : 0) + path.length;
  useLayoutEffect(() => {
    returnToList.current = depth ? () => {
      savedScrolls.current.splice(1);
      setPathState([]);
      setSelectedTagState(null);
    } : null;
    return () => { returnToList.current = null; };
  }, [depth, returnToList]);
  const prevDepth = useRef(depth);
  const rememberScroll = () => {
    scrollAtTap.current = mainRef.current?.scrollTop ?? 0;
  };
  const setPath: typeof setPathState = (v) => {
    rememberScroll();
    setPathState(v);
  };
  const setSelectedTag: typeof setSelectedTagState = (v) => {
    rememberScroll();
    setSelectedTagState(v);
  };
  useLayoutEffect(() => {
    const el = mainRef.current;
    const before = prevDepth.current;
    prevDepth.current = depth;
    if (!el || depth === before) return;
    if (depth > before) {
      savedScrolls.current.push({ top: scrollAtTap.current, period });
      el.scrollTop = 0;
    } else {
      const saved = savedScrolls.current.pop();
      el.scrollTop = saved?.top ?? 0;
      returnTop.current = saved?.period === period ? saved.top : null;
    }
  }, [depth]);

  // 期間を動かしても、見ていた節を画面の同じ高さに残す（v4.8.0）。0件の期間で節が消えたり短くなったりしても、押した棒が指の下から逃げない。
  // 続けて動かす間は、初めに見ていた節を覚えておく（0件の月をはさんでも、記録のある月で元の位置に戻る）。自分でスクロールしたら覚え直す
  const held = useRef<HeldView | null>(null);
  const holding = useRef(false);
  const settledTop = useRef(0);
  const sectionKey = (el: Element) => el.getAttribute("aria-label") ?? (el.classList.contains("list-group-title") ? "list" : null);
  const holdView = (first?: Element | null) => {
    const main = mainRef.current;
    if (!main) return;
    holding.current = true;
    if (!first && held.current && Math.abs(main.scrollTop - settledTop.current) <= 1) return;
    if (main.scrollTop === 0 && !first) {
      held.current = null;
      return;
    }
    const view = main.getBoundingClientRect();
    const sections = [...main.children]
      .map((el) => ({ el, key: sectionKey(el), rect: el.getBoundingClientRect() }))
      .filter(({ key, rect }) => key !== null && rect.height > 0 && rect.bottom > view.top + 8 && rect.top < view.bottom - 8)
      .sort((a, b) => Number(b.el.contains(first ?? null)) - Number(a.el.contains(first ?? null)) || a.rect.top - b.rect.top)
      .map(({ key, rect }) => ({ key: key!, top: rect.top - view.top }));
    held.current = { sections, scrollTop: main.scrollTop };
  };
  /** 中身の高さ（下に足した空きを除く）と、足す空きの付け替え */
  const spaceOf = (main: HTMLElement) => {
    const space = main.querySelector<HTMLElement>(":scope > .fab-space");
    if (!space) return null;
    const now = Number.parseFloat(space.style.getPropertyValue("--extra")) || 0;
    const content = space.getBoundingClientRect().bottom - main.getBoundingClientRect().top + main.scrollTop - now + Number.parseFloat(getComputedStyle(main).paddingBottom);
    return { now, content, set: (px: number) => space.style.setProperty("--extra", `${px}px`) };
  };
  /** 足した空きは、いまの位置に要る分まで減らす（上へ流したあとや、明細が増えたあとに残さない） */
  const trimSpace = () => {
    const main = mainRef.current;
    const space = main && spaceOf(main);
    if (!main || !space || space.now === 0) return;
    const need = extraSpace(main.scrollTop, main.clientHeight, space.content);
    if (need < space.now) space.set(need);
  };
  useLayoutEffect(() => {
    const main = mainRef.current;
    const space = main && spaceOf(main);
    if (!main || !space) return;
    if (!holding.current) held.current = null;
    holding.current = false;
    const back = returnTop.current;
    returnTop.current = null;
    if (back !== null) {
      space.set(extraSpace(back, main.clientHeight, space.content));
      main.scrollTop = back;
      return;
    }
    if (!held.current) {
      trimSpace();
      return;
    }
    const view = main.getBoundingClientRect();
    const positions = new Map<string, number>();
    for (const el of main.children) {
      const key = sectionKey(el);
      const rect = el.getBoundingClientRect();
      if (key !== null && rect.height > 0 && !positions.has(key)) positions.set(key, rect.top - view.top + main.scrollTop);
    }
    const next = heldPosition(held.current, positions, main.clientHeight, space.content);
    space.set(next.extra);
    main.scrollTop = next.scrollTop;
    settledTop.current = main.scrollTop;
  }, [period, depth]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(trimSpace, [data]); // eslint-disable-line react-hooks/exhaustive-deps

  const range = summaryRange(period, weekStart, paydayBoundary);
  const endDay = range.end && (today > range.end || today < range.start) ? range.end : today;
  const chartKey = `${period.kind}:${range.start}:${range.end}`;
  const shortDate = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
  const txs = data?.transactions;
  const categories = data?.categories;
  const applied = useMemo(() => (txs ? computeAllocation(txs).applied : undefined), [txs]);
  const spend = useMemo(() => spendByTx((data?.reserveMoves ?? []).filter((m) => m.deletedAt === null)), [data]);
  const fixed = useMemo(() => fixedCategoryIds(categories ?? []), [categories]);
  // 収入の行き先の基準（v1.10.0）。初めは手取り。控除が無い期間は額面と同じなので切り替えを出さない
  const [destBasis, setDestBasis] = useState<DestinationBasis>(() => (readPref(PREF_DEST_BASIS) === "gross" ? "gross" : "takeHome"));
  const chooseDestBasis = (basis: DestinationBasis) => { setDestBasis(basis); writePref(PREF_DEST_BASIS, basis); };
  const destination = useMemo(() => (data && txs ? incomeDestination({ transactions: txs, categories: data.categories, accounts: data.accounts, reserveMoves: data.reserveMoves, reserves: data.reserves }, range, applied, destBasis) ?? incomeDestination({ transactions: txs, categories: data.categories, accounts: data.accounts, reserveMoves: data.reserveMoves, reserves: data.reserves }, range, applied, "gross") : null), [data, txs, range.start, range.end, applied, destBasis]); // eslint-disable-line react-hooks/exhaustive-deps
  const accountNames = useMemo(() => new Map((data?.accounts ?? []).map((a) => [a.id, a.name])), [data]);

  const totals = useMemo(() => (txs ? summarize(txs, range, applied) : null), [txs, range.start, range.end, applied]); // eslint-disable-line react-hooks/exhaustive-deps
  const breakdown = useMemo(() => (txs && categories ? categoryBreakdown(txs, categories, kind, range, applied) : null), [txs, categories, kind, range.start, range.end, applied]); // eslint-disable-line react-hooks/exhaustive-deps
  const comparisons = useMemo(() => {
    if (!txs || !categories || (period.kind !== "month" && period.kind !== "year")) return null;
    // v1.3.0：今日を含む月・年は、前の期間を同じ日まで切って比べる（範囲の計算は summaryLogic）。前年同月差はなくした。
    // v4.7.0：給料日区切りの進行中は、今回の初日から今日までと同じ日数で前の区切りを切る（前の区切りの末日まで）
    // 比べる期間（切ったあとの範囲）に記録が無いときは null（差を出さない）
    const target = previousComparisonRange(period, today, weekStart, paydayBoundary);
    if (!target) return null;
    const previous = comparableBreakdown(txs, categories, kind, target.range, applied);
    return previous ? { previous, range: target.range, sameDay: target.sameDay, shortDays: target.shortDays ?? 0 } : null;
  }, [txs, categories, kind, period, weekStart, applied, today, paydayBoundary]);
  // 比べている範囲の一言（今の期間を見ているときだけ。分類の一覧の見出しの下と、分類を押した先に1回だけ）
  // v4.7.0：給料日区切りの進行中は「前の区切り：…（同じ日数まで）」、前の区切りの末日で切った日だけ「（最後まで・○日短い）」
  const comparisonNote = comparisons?.sameDay && (period.kind === "month" || period.kind === "year")
    ? comparisonRangeLabel(period.kind === "month" && paydayBoundary ? "payday" : period.kind, comparisons.range, comparisons.shortDays) : null;
  const kinds = useMemo(() => (txs ? moneyKindBreakdown(txs, range, fixed) : null), [txs, fixed, range.start, range.end]); // eslint-disable-line react-hooks/exhaustive-deps
  const tagSpend = useMemo(() => (txs ? tagSpendBreakdown(txs, range, fixed, tagDefs) : null), [txs, fixed, tagDefs, range.start, range.end]); // eslint-disable-line react-hooks/exhaustive-deps
  // 推移の棒の並びは、選んだ期間と別に持つ（棒を押しても並びは動かず、選んだ印だけが移る。v4.8.0）
  const [storedWindow, setStoredWindow] = useState<TrendWindow | null>(null);
  const trendWindow = followTrendWindow(storedWindow, period, today, txs ?? [], weekStart, paydayBoundary);
  if (trendWindow !== storedWindow) setStoredWindow(trendWindow);
  const trendRanges = useMemo(() => summaryTrendRanges(trendWindow.end, txs ?? [], weekStart, paydayBoundary, trendWindow.years), [trendWindow, txs, weekStart, paydayBoundary]);
  const linkTo = (bars: readonly DateRange[]): ChartLink | undefined => period.kind === "custom" ? undefined : {
    // 開始日だけ同じ棒（予算の記録の期間が違うなど）は、選択中にしない
    selected: bars.findIndex((b) => sameRange(b, range)),
    scope: `${range.start}:${range.end}`,
    current: bars.findIndex((b) => b.start <= today && today <= b.end),
    onSelect: (i, chart) => {
      // 予算の記録の区切りが集計の区切りと違う棒は、画面全体を動かさずグラフの中だけで選ぶ
      const to = trendRanges.find((r) => sameRange(r, bars[i]));
      if (!to) return false;
      if (sameRange(to, range)) return true;
      holdView(chart);
      setPeriod((p) => ({ ...p, anchor: to.start }));
      return true;
    },
  };
  const trendLink = linkTo(trendRanges);
  // 連動しないとき（任意の期間）だけ、期間が変わったらグラフの選択を作り直す
  const trendChartKey = trendLink ? period.kind : chartKey;
  const trendLabels = trendRanges.map(({ start }) => period.kind === "week" || (period.kind === "month" && paydayBoundary) ? shortDate(start) : period.kind === "year" ? `${Number(start.slice(0, 4))}年` : monthLabel(start));
  const trendDetails = period.kind === "month" && paydayBoundary
    ? trendRanges.map((span) => `${shortDate(span.start)}〜${shortDate(span.end)}`) : trendLabels;
  const trendUnit = period.kind === "week" ? "週" : period.kind === "year" ? "年" : "月";
  const kindPeriods = useMemo(() => txs ? trendRanges.map((span) => moneyKindBreakdown(txs, span, fixed).rows) : [], [txs, trendRanges, fixed]);
  // 予算の月と集計の月が同じ区切りのときだけ、推移と同じ並びで連動させる（年・任意の月の棒は期間の中の内訳なので連動しない）
  const budgetSameUnit = period.kind === "week" || (period.kind === "month" && (settings.budgetMonthBoundary === "calendar" || !!paydayBoundary));
  const trendEndDay = trendRanges[trendRanges.length - 1]?.end ?? endDay;
  const budgetEndDay = budgetSameUnit ? trendEndDay : endDay;
  const budgetBars = useMemo(() => {
    if (!txs || !data) return [];
    return period.kind === "week"
      ? weekBudgetBars(data.budgetSnapshots, txs, budgetEndDay, spend, fixed, 12, weekStart)
      : monthBudgetBars(data.budgetSnapshots, txs, budgetEndDay, spend, fixed, 12, settings);
  }, [txs, data, period.kind, budgetEndDay, spend, fixed, weekStart, settings]);
  const incomeExpense = useMemo(() => txs ? trendRanges.map((span) => summarize(txs, span, applied)) : [], [txs, trendRanges, applied]);
  const budgetLink = budgetSameUnit ? linkTo(budgetBars) : undefined;
  const paydayEndDay = paydayBoundary ? trendEndDay : endDay;
  const paydayBars = useMemo(() => data && period.kind === "month" ? paydayUsableTrend(data, settings, today, 12, paydayEndDay) : [], [data, period.kind, settings, today, paydayEndDay]);
  const paydayLink = paydayBoundary ? linkTo(paydayBars) : undefined;
  const assets = useMemo(() => txs && data ? assetTrendAt(data.accounts, txs, trendRanges.map((span) => span.end)) : null, [txs, data, trendRanges]);
  const targets = useMemo(() => new Map((categories ?? []).filter((c) => c.monthlyTarget).map((c) => [c.id, c.monthlyTarget!])), [categories]);
  const adjust = useMemo(() => (txs && data ? adjustmentStats(txs, data.accounts, range) : null), [txs, data, range.start, range.end]); // eslint-disable-line react-hooks/exhaustive-deps

  const changeKind = (k: SummaryPeriodKind) => setPeriod((p) => periodAround(k, switchDay(p, today, weekStart, paydayBoundary), p, weekStart, paydayBoundary));
  const shift = (n: number) => {
    holdView();
    setPeriod((p) => shiftSummaryPeriod(p, n, paydayBoundary));
  };
  const sectionAvailable = (key: string) => (key !== "budget" || settings.budgetMode !== "none")
    && (key !== "tag" || settings.recordingFields?.tags !== false);
  const visible = (key: string) => sectionAvailable(key) && isSummarySectionVisible(settings, key);
  const toggleSection = (key: string) => {
    const hidden = hiddenSummarySections(settings);
    void onSettingsChange({ ...settings, summaryTagSplit: true, hiddenSummarySections: hidden.includes(key) ? hidden.filter((item) => item !== key) : [...hidden, key] });
  };
  const [openDestinations, setOpenDestinations] = useState<string[]>([]);
  const destinationId = (key: string, categoryId?: string) => `${key}:${categoryId ?? ""}`;
  const onOrderPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (!draggedSection.current) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-summary-key]")?.dataset.summaryKey;
    setDropTarget(target && target !== draggedSection.current ? target : null);
  };
  const onOrderPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    const from = draggedSection.current;
    if (!from) return;
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-summary-key]")?.dataset.summaryKey;
    event.currentTarget.releasePointerCapture(event.pointerId);
    draggedSection.current = null;
    setDropTarget(null);
    if (!target || target === from) return;
    const next = moveSummarySection(sectionOrderRef.current, from, target);
    sectionOrderRef.current = next;
    setSectionOrder(next);
    void onSettingsChange({ ...settings, summarySectionOrder: next });
  };

  const title = (() => {
    if (period.kind === "week") return weekTitle(period.anchor);
    if (period.kind === "month") return paydayBoundary ? `${shortDate(range.start)}〜${shortDate(range.end)}` : monthTitle(period.anchor.slice(0, 7));
    if (period.kind === "year") return `${period.anchor.slice(0, 4)}年`;
    if (!range.start || !range.end) return "任意の期間";
    const dateTitle = (date: string) => `${date.slice(0, 4) === today.slice(0, 4) ? "" : `${date.slice(0, 4)}/`}${shortDate(date)}`;
    return range.start === range.end ? dateTitle(range.start) : `${dateTitle(range.start)}〜${dateTitle(range.end)}`;
  })();

  // 前・期間・次の1行だけを上に固定する（スクロールの外に置く）。週・月・年・任意の切り替えは一緒に流れる
  const periodBar = (
      <div className="period-nav period-bar">
        <button type="button" className="icon-btn" aria-label="前の期間" onClick={() => shift(-1)}>
          <Icon name="chevron-left" size={22} />
        </button>
        <span className="period-title">{title}</span>
        <button type="button" className="icon-btn" aria-label="次の期間" onClick={() => shift(1)}>
          <Icon name="chevron-right" size={22} />
        </button>
      </div>
  );
  const periodControls = (
    <>
      <div className="segmented" role="group" aria-label="期間の種類">
        {(["week", "month", "year", "custom"] as const).map((k) => (
          <button key={k} type="button" className={`seg${period.kind === k ? " on" : ""}`} aria-pressed={period.kind === k} onClick={() => changeKind(k)}>
            {KIND_LABELS[k]}
          </button>
        ))}
      </div>
      {period.kind === "custom" && (
        <div className="date-range">
          <input type="date" className="text-input" aria-label="開始日" value={period.customStart} onChange={(e) => setPeriod((p) => ({ ...p, customStart: e.target.value }))} />
          <span className="unit">〜</span>
          <input type="date" className="text-input" aria-label="終了日" value={period.customEnd} onChange={(e) => setPeriod((p) => ({ ...p, customEnd: e.target.value }))} />
        </div>
      )}
      {period.kind !== "custom" && !(period.kind === "month" && paydayBoundary) && (
        <p className="field-hint center">
          {shortDate(range.start)}〜{shortDate(range.end)}
        </p>
      )}
    </>
  );

  const header = (
    <header className="topbar">
      {(path.length > 0 || selectedTag !== null) && (
        <button
          type="button"
          className="icon-btn"
          aria-label="戻る"
          onClick={() => selectedTag !== null ? setSelectedTag(null) : setPath((p) => p.slice(0, -1))}
        >
          <Icon name="chevron-left" size={22} />
        </button>
      )}
      <h1 className="topbar-title">{selectedTag ? focusLabel(selectedTag, tagDefs) : path.length > 0 ? path[path.length - 1].name : "集計"}</h1>
      {path.length === 0 && selectedTag === null && (
        <TopActions top={top} range={range} />
      )}
      {path.length > 0 && selectedTag === null && path[path.length - 1].id !== null && (
        <KebabMenu items={[{ label: "分類を編集", onSelect: () => onOpenSettingsTo({ page: "categories", kind, leafId: path[path.length - 1].id ?? undefined }) }]} />
      )}
    </header>
  );

  const loading = !data && !error;
  const select = (tx: Transaction) => {
    if (tx.type === "adjustment") setAdjusting(tx);
    else onEdit(tx);
  };

  // 右下の＋（v4.8.0）。集計の本体と分類の詳細だけ。タグ・お金の種類からは分類が1つに決まらないので置かない（本人決定）
  const openEntryOn = (date: string) => {
    setPicking(false);
    const at = path.length > 0 ? path[path.length - 1] : null;
    const context = at && categories ? categoryContext(categories, at.id, kind) : {};
    onOpenEntry({
      kind: "new",
      date,
      type: at ? kind : "expense",
      prefill: context.categoryId ? { categoryId: context.categoryId } : undefined,
      from: { range, categoryParentId: context.categoryParentId },
    });
  };
  const addEntry = () => {
    const date = summaryEntryDate(range, today);
    if (date) openEntryOn(date);
    else setPicking(true);
  };
  const datePicker = picking && <DatePickSheet range={range} today={today} weekStart={weekStart} onPick={openEntryOn} onClose={() => setPicking(false)} />;

  // v3.6.0：押した先の3つの画面（分類・タグ・お金の種類）は同じ並び。合計と回数 → 前の期間との差 → 全期間 → 推移（棒）→ 中の内訳 → 明細
  // 差の言葉は集計の内訳の一覧と同じ（前月差／前の区切りとの差／前年差。v3.9.0で2026-12-07の決定にそろえた）
  const previousLabel = period.kind === "week" ? "前週差" : period.kind === "month" ? (paydayBoundary ? "前の区切りとの差" : "前月差") : period.kind === "year" ? "前年差" : "前の期間との差";
  const previousRange = range.start && range.end
    ? previousComparisonRange(period, today, weekStart, paydayBoundary)?.range ?? summaryRange(shiftSummaryPeriod(period, -1, paydayBoundary), weekStart, paydayBoundary)
    : null;
  const ALL_TIME = { start: "", end: "9999-12-31" };
  // 押した先の画面の一番上の1つのまとめ（2026-12-07 本人決定。v3.9.0）：合計・回数、その下の小さい字に前の期間との差・平均・中央値（3回以上）、全期間
  const summaryCard = (ariaLabel: string, total: number, count: number, valueClass: string, amounts: readonly number[], previous: { total: number; count: number } | null, history: { total: number; dates: readonly string[] }) => {
    const dates = [...history.dates].sort();
    const stats = perEntryStats(amounts);
    const parts = [
      previous && previous.count > 0 ? `${previousLabel} ${formatYen(categoryDifference(total, previous.total))}` : null,
      stats ? `平均 ${formatYen(stats.average)}` : null,
      stats ? `中央値 ${formatYen(stats.median)}` : null,
    ].filter((x): x is string => x !== null);
    return (
      <section className="card band two" aria-label={ariaLabel}>
        <div>
          <p className="band-label">合計</p>
          <p className={`band-value ${valueClass}`}>{formatYen(total)}</p>
        </div>
        <div>
          <p className="band-label">回数</p>
          <p className="band-value">{count}回</p>
        </div>
        {parts.length > 0 && <p className="band-note">{parts.join("・")}</p>}
        {previous && previous.count > 0 && comparisonNote && <p className="band-note">{comparisonNote}</p>}
        {dates.length > 0 && <p className="band-note">全期間 {formatYen(history.total)}（{formatShortDate(dates[0], today)}〜{formatShortDate(dates[dates.length - 1], today)}）</p>}
      </section>
    );
  };

  // ---- お金の種類・タグの画面（v3.0.0：お金の種類を押すと、その中のタグの割合。タグを押すと、そのタグの直近12か月） ----
  if (selectedTag && data && txs && categories) {
    const label = focusLabel(selectedTag, tagDefs);
    const detail = focusDetail(txs, categories, selectedTag, range, fixed, tagDefs);
    const inner = settings.recordingFields?.tags !== false && selectedTag.kind === "money" && selectedTag.key !== "deduction" ? tagSpendBreakdown(txs, range, fixed, tagDefs, selectedTag.key) : null;
    const innerRows = inner ? inner.rows.filter((r) => r.amount > 0) : [];
    const tagTrend = trendRanges.map((span) => focusDetail(txs, categories, selectedTag, span, fixed, tagDefs).total);
    const tagHistory = focusDetail(txs, categories, selectedTag, ALL_TIME, fixed, tagDefs);
    const previous = previousRange ? focusDetail(txs, categories, selectedTag, previousRange, fixed, tagDefs) : null;
    const tagId = selectedTag.kind === "tag" ? selectedTag.id : undefined;
    const trendColor = selectedTag.kind === "money" ? KIND_COLORS[selectedTag.key]
      : tagId === undefined || tagId === null ? NO_TAG_COLOR : tagColor(tagDefs.find((d) => d.id === tagId) ?? { colorIndex: 0 });
    const trendKey = selectedTag.kind === "money" ? selectedTag.key : String(tagId);
    return (
      <>
        {header}
        {periodBar}
        <main ref={mainRef} className="content entries-content summary-content" onScroll={trimSpace}>
          {periodControls}
          {summaryCard(`${label}の合計`, detail.total, detail.count, "expense", detail.transactions.map((tx) => countedExpense(tx)), previous,
            { total: tagHistory.total, dates: tagHistory.transactions.map((tx) => tx.date) })}
          {trendLabels.length > 0 && (
            <section className="card summary-section" aria-label={`${trendUnit}ごとの推移`}>
              <h2>{trendUnit}ごとの推移</h2>
              <SelectableChart key={`${trendChartKey}:${trendKey}`} link={trendLink} detail={!trendLink} labels={trendDetails}
                rows={(i) => [{ key: "v", label, value: tagTrend[i] }]}>
                {(selection) => <BarChart labels={trendLabels}
                  series={[{ key: "v", label, color: trendColor, values: tagTrend }]}
                  ariaLabel={`${label}の${trendUnit}ごとの推移`} {...selection} />}
              </SelectableChart>
            </section>
          )}
          {inner && (
            <section className="card summary-section" aria-label={`${label}のタグ`}>
              <h2>タグ</h2>
              {innerRows.length === 0 ? (
                <p className="empty-note">この期間の明細はありません</p>
              ) : (
                <>
                  <ul className="tag-bars">
                    {innerRows.map((r) => (
                      <SpendBar key={r.id ?? "none"} label={r.name} color={tagRowColor(r)} amount={r.amount} ratio={r.ratio} />
                    ))}
                  </ul>
                  {inner.overlap && <p className="muted small tag-overlap-note">1つの明細に複数のタグがあると、合計は100%をこえます</p>}
                </>
              )}
            </section>
          )}
          <section className="card summary-section" aria-label="分類ごとの回数と金額">
            <h2>分類ごとの回数と金額</h2>
            {detail.categories.length === 0 ? (
              <p className="empty-note">この期間の明細はありません</p>
            ) : (
              <ul className="list">
                {detail.categories.map((category) => (
                  <li key={category.id ?? "none"} className="list-row static">
                    <span className="list-main">
                      <span className="list-name">{category.name}</span>
                      <span className="list-sub">{category.count}回{category.stats ? `・平均 ${formatYen(category.stats.average)}・中央値 ${formatYen(category.stats.median)}` : ""}</span>
                    </span>
                    <span className="list-amount">{formatYen(category.amount)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <h2 className="list-group-title">明細（金額の大きい順）</h2>
          {detail.transactions.length > 0 ? (
            <section className="card list-card tag-detail-list">
              <ul className="list">
                {detail.transactions.map((transaction) => (
                  <li key={transaction.id}>
                    <span className="tag-detail-date">{formatShortDate(transaction.date, today)}</span>
                    <TxRow tx={transaction} accountNames={accountNames} categories={categories} onSelect={select} />
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <p className="empty-note">この期間の明細はありません</p>
          )}
          <div className="fab-space" aria-hidden="true" />
        </main>
        {tabBar}
        {toast}
      </>
    );
  }

  // ---- 分類の画面（大分類→小分類） ----
  if (path.length > 0 && data && txs && categories && breakdown) {
    const step = path[path.length - 1];
    const parentStep = path.length === 2 ? path[0] : null;
    const rowsInfo = parentStep ? null : breakdown.rows.find((r) => r.id === step.id);
    const trend = trendRanges.map((span) => categoryTransactions(txs, categories, step.id, kind, span)
      .reduce((total, tx) => total + (kind === "expense" ? countedExpense(tx) : countedIncome(tx, applied)), 0));
    const items = categoryTransactions(txs, categories, step.id, kind, range);
    const groups = groupByDay(items, undefined, applied);
    const sum = items.reduce((s, t) => s + (kind === "expense" ? countedExpense(t) : countedIncome(t, applied)), 0);
    const kids = rowsInfo?.children ? childPalette(rowsInfo.children) : [];
    const amounts = items.map((tx) => kind === "expense" ? countedExpense(tx) : countedIncome(tx, applied)).filter((amount) => amount > 0);
    const amountOf = (tx: Transaction) => kind === "expense" ? countedExpense(tx) : countedIncome(tx, applied);
    const previousItems = previousRange ? categoryTransactions(txs, categories, step.id, kind, previousRange).filter((tx) => amountOf(tx) > 0) : null;
    const historyItems = categoryTransactions(txs, categories, step.id, kind, ALL_TIME).filter((tx) => amountOf(tx) > 0);
    // 給料明細の控除だけの分類には＋を出さない（控除は給料明細から入れる）
    const deductionOnly = kind === "expense" && historyItems.length > 0 && historyItems.every(isPayrollDeduction);
    return (
      <>
        {header}
        {periodBar}
        <main ref={mainRef} className="content entries-content summary-content" onScroll={trimSpace}>
          {periodControls}
          {summaryCard("この分類の合計", sum, amounts.length, kind === "expense" ? "expense" : "income", amounts,
            previousItems ? { total: previousItems.reduce((s, tx) => s + amountOf(tx), 0), count: previousItems.length } : null,
            { total: historyItems.reduce((s, tx) => s + amountOf(tx), 0), dates: historyItems.map((tx) => tx.date) })}
          {trendLabels.length > 0 && <section className="card summary-section" aria-label={`${trendUnit}ごとの推移`}>
            <h2>{trendUnit}ごとの推移</h2>
            <SelectableChart key={`${trendChartKey}:${step.id}`} link={trendLink} detail={!trendLink} labels={trendDetails}
              rows={(i) => [{ key: "v", label: step.name, value: trend[i] }]}>
              {(selection) => <BarChart labels={trendLabels}
                series={[{ key: "v", label: step.name, color: kind === "expense" ? EXPENSE : INCOME, values: trend }]}
                ariaLabel={`${step.name}の${trendUnit}ごとの推移`} {...selection} />}
            </SelectableChart>
          </section>}
          {kids.length > 0 && (
            <section className="card summary-section" aria-label="小分類">
              <h2>小分類</h2>
              <div className="pie-wrap">
                <PieChart
                  slices={pieSlices(kids).map((r): PieSlice => ({ key: r.id ?? "other", label: r.name, value: r.amount, color: r.color }))}
                  center={{ top: kind === "expense" ? "支出" : "収入", bottom: formatCompact(rowsInfo!.amount) }}
                  onSelect={(key) => {
                    const r = kids.find((x) => (x.id ?? "other") === key);
                    if (r && r.id) setPath((p) => [...p, { id: r.id, name: r.name }]);
                  }}
                />
              </div>
              <CategoryList targets={kind === "expense" ? targets : undefined} rows={kids} onPick={(r) => r.id && setPath((p) => [...p, { id: r.id, name: r.name }])} />
            </section>
          )}
          <h2 className="list-group-title">この期間の明細（{items.length}件）</h2>
          {groups.map((g) => (
            <DayGroup key={g.date} group={g} accountNames={accountNames} categories={categories} onSelect={select} />
          ))}
          {groups.length === 0 && <p className="empty-note">この期間の明細はありません</p>}
          <div className="fab-space" aria-hidden="true" />
        </main>
        {!deductionOnly && <Fab onClick={addEntry} />}
        {tabBar}
        {datePicker}
        {toast}
      </>
    );
  }

  // ---- 集計タブ本体 ----
  const slices = breakdown ? pieSlices(breakdown.rows) : [];
  const assetSeries = assets
    ? [
        { key: "usable", label: "使える資産の合計", color: PALETTE[0], values: assets.usable as ReadonlyArray<number | null> },
        ...assetSel
          .map((id, i) => {
            const a = assets.accounts.find((x) => x.id === id);
            return a ? { key: id, label: a.name, color: PALETTE[(i + 1) % PALETTE.length], values: a.values as ReadonlyArray<number | null> } : null;
          })
          .filter((x): x is NonNullable<typeof x> => x !== null),
      ]
    : [];
  const selectableAccounts = (data?.accounts ?? []).filter((a) => a.deletedAt === null && !a.hidden);

  return (
    <>
      {header}
      {periodBar}
      <main ref={mainRef} className="content entries-content summary-content" onScroll={trimSpace}>
        {error && (
          <p className="notice danger" role="alert">
            {error}
          </p>
        )}
        {loading && <p className="muted small">データを準備しています…</p>}
        {periodControls}

        {totals && (
          <section className="card band" aria-label="期間の合計">
            <div>
              <p className="band-label">収入</p>
              <p className="band-value income">{formatYen(totals.income)}</p>
            </div>
            <div>
              <p className="band-label">支出</p>
              <p className="band-value expense">{formatYen(totals.expense)}</p>
            </div>
            <div>
              <p className="band-label">合計</p>
              <p className={`band-value${totals.total < 0 ? " expense" : ""}`}>{formatYen(totals.total)}</p>
            </div>
          </section>
        )}

        {visible("destination") && destination && (
          <section className="card summary-section" aria-label="収入の行き先" style={{ order: sectionOrder.indexOf("destination") + 1 }}>
            <div className="section-head-row">
              <h2>収入の行き先</h2>
              {destination.deduction > 0 && (
                <div className="segmented dest-switch" role="group" aria-label="割合の基準">
                  {(["takeHome", "gross"] as const).map((b) => <button key={b} type="button" className={`seg${destination.basis === b ? " on" : ""}`} aria-pressed={destination.basis === b} onClick={() => chooseDestBasis(b)}>{b === "takeHome" ? "手取り" : "額面"}</button>)}
                </div>
              )}
            </div>
            <p className="field-hint">{destination.deduction > 0 ? (destination.basis === "takeHome" ? "手取り" : "額面") : "収入"} {formatYen(destination.base)}＝100%</p>
            {destination.over > 0 && <div className="dest-scale" aria-hidden="true"><span style={{ right: `${(1 - destination.baseLine) * 100}%` }}>{destination.deduction > 0 ? (destination.basis === "takeHome" ? "手取り" : "額面") : "収入"} 100%</span></div>}
            <div className="dest-bar" role="img" aria-label={`収入の行き先：${destination.segments.map((g) => `${g.label}${percent(g.baseRatio)}`).join("、")}`}>
              {destination.segments.map((g, i) => (
                <span key={`${g.key}${g.categoryId ?? ""}`} className={`dest-seg dest-${g.key}`} style={{ width: `${g.ratio * 100}%`, ...(g.key === "variable" ? { opacity: 1 - (i % 3) * 0.18 } : {}) }} />
              ))}
              {destination.over > 0 && <span className="dest-over" style={{ left: `${destination.baseLine * 100}%` }} aria-hidden="true" />}
              {destination.over > 0 && <span className="dest-line" style={{ left: `${destination.baseLine * 100}%` }} aria-hidden="true" />}
            </div>
            <ul className="list dest-list">
              {destination.segments.map((g) => {
                const id = destinationId(g.key, g.categoryId);
                const open = openDestinations.includes(id);
                return <li key={id}>
                  {g.details.length > 0 ? <button type="button" className="list-row dest-row" aria-expanded={open} onClick={() => setOpenDestinations((current) => open ? current.filter((item) => item !== id) : [...current, id])}>
                    <span className="list-main"><span className="list-name"><span className={`legend-dot dest-${g.key}`} />{g.label}</span></span>
                    <span className="cat-ratio">{percent(g.baseRatio)}</span><span className="list-amount">{formatYen(g.amount)}</span><span className={`dest-chevron${open ? " open" : ""}`}>›</span>
                  </button> : <div className="list-row static"><span className="list-main"><span className="list-name"><span className={`legend-dot dest-${g.key}`} />{g.label}</span></span><span className="cat-ratio">{percent(g.baseRatio)}</span><span className="list-amount">{formatYen(g.amount)}</span></div>}
                  {open && <ul className="dest-details">{g.details.map((detail) => <li key={detail.id} className="dest-detail"><span>{detail.label}</span><span>{formatYen(detail.amount)}</span><span>{percent(detail.baseRatio)}</span></li>)}</ul>}
                </li>;
              })}
            </ul>
            {destination.over > 0 && <p className="field-hint caution">行き先の合計は {percent(destination.usedRatio)}。{destination.deduction > 0 ? (destination.basis === "takeHome" ? "手取り" : "額面") : "収入"}を{formatYen(destination.over)}こえています</p>}
          </section>
        )}

        {visible("category") && breakdown && categories && (
          <section className="card summary-section" aria-label={kind === "expense" ? "支出の内訳" : "収入の内訳"} style={{ order: sectionOrder.indexOf("category") + 1 }}>
            <div className="section-head-row">
              <h2>{kind === "expense" ? "支出の内訳" : "収入の内訳"}</h2>
              {kind === "expense" && (
                <button type="button" className="text-btn" onClick={() => onOpenSettingsTo({ page: "targets" })}>
                  目安
                </button>
              )}
            </div>
            {comparisonNote && breakdown.rows.length > 0 && <p className="muted small comparison-range">{comparisonNote}</p>}
            <div className="segmented" role="group" aria-label="支出か収入か">
              {(["expense", "income"] as const).map((k) => (
                <button key={k} type="button" className={`seg${kind === k ? " on" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>
                  {k === "expense" ? "支出" : "収入"}
                </button>
              ))}
            </div>
            {breakdown.rows.length === 0 ? (
              <p className="empty-note">この期間の{kind === "expense" ? "支出" : "収入"}はありません</p>
            ) : (
              <>
                <div className="pie-wrap">
                  <PieChart
                    slices={slices.map((r): PieSlice => ({ key: r.id ?? (r.name === "その他" ? "other" : "none"), label: r.name, value: r.amount, color: r.color }))}
                    center={{ top: kind === "expense" ? "支出" : "収入", bottom: formatCompact(breakdown.total) }}
                    onSelect={(key) => {
                      const r = breakdown.rows.find((x) => (x.id ?? "none") === key);
                      if (r) setPath([{ id: r.id, name: r.name }]);
                    }}
                  />
                </div>
                <CategoryList targets={kind === "expense" ? targets : undefined} rows={breakdown.rows} onPick={(r) => setPath([{ id: r.id, name: r.name }])} comparisons={comparisons} periodKind={period.kind} paydayMonth={!!paydayBoundary && period.kind === "month"} />
              </>
            )}
          </section>
        )}

        {visible("moneyType") && kinds && (() => {
          const series = MONEY_KIND_KEYS.map((key) => ({ key, label: MONEY_KIND_LABELS[key], color: KIND_COLORS[key],
            values: kindPeriods.map((rows) => rows.find((row) => row.key === key)!.amount) }));
          return (
          <section className="card summary-section" aria-label="お金の種類" style={{ order: sectionOrder.indexOf("moneyType") + 1 }}>
            <h2>お金の種類</h2>
            <ul className="tag-bars">
              {kinds.rows.map((r) => (
                <SpendBar key={r.key} label={MONEY_KIND_LABELS[r.key]} color={KIND_COLORS[r.key]} amount={r.amount} ratio={r.ratio} onClick={() => setSelectedTag({ kind: "money", key: r.key })} />
              ))}
            </ul>
            {trendLabels.length > 0 && <>
            <h3>{trendUnit}ごとの推移（お金の種類）</h3>
            <SelectableChart key={trendChartKey} link={trendLink} labels={trendDetails}
              rows={(i) => series.map((item) => ({ ...item, value: item.values[i] }))}>
              {(selection) => <BarChart labels={trendLabels} series={series} stacked ariaLabel="お金の種類別の推移" {...selection} />}
            </SelectableChart>
            <Legend items={series} />
            </>}
          </section>
          );
        })()}

        {visible("tag") && tagSpend && (() => {
          const rowsById = new Map(tagSpend.rows.filter((row) => row.amount > 0).map((row) => [row.id, row]));
          const rows = activeTags(tagDefs).flatMap((tag) => rowsById.get(tag.id) ?? []);
          const untagged = rowsById.get(null);
          return <section className="card summary-section" aria-label="タグ" style={{ order: sectionOrder.indexOf("tag") + 1 }}>
            <div className="section-head-row">
              <h2>タグ</h2>
              <button type="button" className="text-btn" onClick={() => onOpenSettingsTo({ page: "tags" })}>
                編集
              </button>
            </div>
            <TagBars breakdown={tagSpend} rows={rows} onPick={(id) => setSelectedTag({ kind: "tag", id })} />
            {untagged && <ul className="tag-bars untagged-summary">
              <SpendBar label={untagged.name} color={tagRowColor(untagged)} amount={untagged.amount} ratio={untagged.ratio}
                onClick={() => setSelectedTag({ kind: "tag", id: null })} />
            </ul>}
            {!rows.length && !untagged && <p className="empty-note">この期間の明細はありません</p>}
          </section>;
        })()}

        {visible("budget") && budgetBars.length > 0 && (
          <section className="card summary-section" aria-label="予算と実績" style={{ order: sectionOrder.indexOf("budget") + 1 }}>
            <h2>予算と実績</h2>
            <h3>{period.kind === "week" ? "週（直近12週）" : "月（直近12区切り）"}</h3>
            <SelectableChart key={budgetLink ? period.kind : chartKey} link={budgetLink}
              unmatched={`${shortDate(range.start)}〜${shortDate(range.end)}と同じ期間の予算はありません。棒を押すと、その棒の期間の金額を見られます。`}
              labels={budgetBars.map((b) => b.irregular ? `${shortDate(b.start)}〜${shortDate(b.end)}` : b.label)} rows={(i) => {
              const b = budgetBars[i];
              return [
                { key: "budget", label: "予算", value: b.budget, text: b.budget === null ? "未設定" : undefined },
                { key: "spent", label: "使った額", value: b.spent },
                { key: "diff", label: "差（予算−使った額）", value: b.budget === null ? null : b.budget - b.spent },
              ];
            }}>
              {(selection) => <BarChart labels={budgetBars.map((b) => b.label)}
                series={[{ key: "spent", label: "使った額", color: EXPENSE, values: budgetBars.map((b) => b.spent) }]}
                line={{ key: "budget", label: "予算", color: PALETTE[0], values: budgetBars.map((b) => b.budget) }}
                ariaLabel="予算と使った額" {...selection} />}
            </SelectableChart>
            <Legend items={[{ label: "使った額（日々の支出）", color: EXPENSE }, { label: "予算", color: PALETTE[0] }]} />
          </section>
        )}

        {visible("income") && data && trendLabels.length > 0 && (
          <section className="card summary-section" aria-label={`${trendUnit}ごとの収入と支出`} style={{ order: sectionOrder.indexOf("income") + 1 }}>
            <h2>{trendUnit}ごとの収入と支出</h2>
            <SelectableChart key={trendChartKey} link={trendLink} labels={trendDetails} rows={(i) => {
              const m = incomeExpense[i];
              const rate = savingsRate(m.income, m.expense);
              return [
                { key: "income", label: "収入", value: m.income },
                { key: "expense", label: "支出", value: m.expense },
                { key: "diff", label: "差額", value: m.total },
                ...(rate === null ? [] : [{ key: "rate", label: "残った割合", value: null, text: percent(rate) }]),
              ];
            }}>
              {(selection) => <BarChart labels={trendLabels} series={[
                  { key: "income", label: "収入", color: INCOME, values: incomeExpense.map((m) => m.income) },
                  { key: "expense", label: "支出", color: EXPENSE, values: incomeExpense.map((m) => m.expense) },
                ]}
                line={{ key: "diff", label: "差額", color: "#2f8f6b", values: incomeExpense.map((m) => m.total) }}
                ariaLabel={`${trendUnit}ごとの収入と支出と差額`} {...selection} />}
            </SelectableChart>
            <Legend items={[{ label: "収入", color: INCOME }, { label: "支出", color: EXPENSE }, { label: "差額（収入−支出）", color: "#2f8f6b" }]} />
          </section>
        )}

        {visible("payday") && paydayBars.length > 0 && <section className="card summary-section" aria-label="給料日区切りの使える額" style={{ order: sectionOrder.indexOf("payday") + 1 }}>
          <h2>給料日区切りの使える額（直近12区切り）</h2>
          <SelectableChart key={paydayLink ? period.kind : chartKey} link={paydayLink} labels={paydayBars.map((b) => `${shortDate(b.start)}〜${shortDate(b.end)}`)}
            rows={(i) => [{ key: "usable", label: paydayBars[i].current ? "今日の時点" : "区切りの末日時点", value: paydayBars[i].usable }]}>
            {(selection) => <BarChart labels={paydayBars.map((b) => shortDate(b.start))}
              series={[{ key: "usable", label: "使える額", color: PALETTE[0], values: paydayBars.map((b) => b.usable) }]}
              ariaLabel="給料日区切りの使える額" {...selection} />}
          </SelectableChart>
        </section>}

        {visible("asset") && assets && trendLabels.length > 0 && (
          <section className="card summary-section" aria-label="資産の残高の推移" style={{ order: sectionOrder.indexOf("asset") + 1 }}>
            <h2>資産の残高の推移</h2>
            <SelectableChart key={trendChartKey} link={trendLink} labels={trendDetails}
              rows={(i) => assetSeries.map((item) => ({ ...item, value: item.values[i] }))}>
              {(selection) => <LineChart labels={trendLabels} series={assetSeries} ariaLabel="使える資産の合計と、選んだ資産の残高" {...selection} />}
            </SelectableChart>
            <p className="field-hint">
              {period.kind === "week" ? "各週の末日の残高"
                : period.kind === "year" ? "各年の末日の残高"
                : period.kind === "month" && paydayBoundary ? "各区切りの終わり（次の給料日の前日）の残高"
                : "各月の末日の残高"}
            </p>
            <Legend items={assetSeries.map((s) => ({ label: s.label, color: s.color }))} />
            <p className="field-hint">資産を選ぶと、その資産の残高の線を足せます。</p>
            <div className="chips">
              {selectableAccounts.map((a) => (
                <button key={a.id} type="button" className={`chip${assetSel.includes(a.id) ? " on" : ""}`} aria-pressed={assetSel.includes(a.id)} onClick={() => setAssetSel((s) => (s.includes(a.id) ? s.filter((x) => x !== a.id) : [...s, a.id]))}>
                  {a.name}
                </button>
              ))}
            </div>
          </section>
        )}

        {visible("adjust") && adjust && (
          <section className="card summary-section" aria-label="残高修正" style={{ order: sectionOrder.indexOf("adjust") + 1 }}>
            <h2>残高修正</h2>
            <p className="field-hint">つけ忘れが多い資産がわかります</p>
            {adjust.count === 0 ? (
              <p className="empty-note">この期間の残高修正はありません</p>
            ) : (
              <>
                <dl className="rows">
                  <div className="row">
                    <dt>回数</dt>
                    <dd>{adjust.count}回</dd>
                  </div>
                  <div className="row">
                    <dt>増えた合計</dt>
                    <dd>{adjust.up > 0 ? "＋" : ""}{formatYen(adjust.up)}</dd>
                  </div>
                  <div className="row">
                    <dt>減った合計</dt>
                    <dd>{adjust.down > 0 ? "−" : ""}{formatYen(adjust.down)}</dd>
                  </div>
                </dl>
                <h3>資産ごとの回数</h3>
                <ul className="list">
                  {adjust.byAccount.map((a) => (
                    <li key={a.id} className="list-row static">
                      <span className="list-main">
                        <span className="list-name">{a.name}</span>
                      </span>
                      <span className="list-amount">{a.count}回</span>
                    </li>
                  ))}
                </ul>
                <p className="field-hint">回数が多い資産は、入力が漏れやすいところです。</p>
              </>
            )}
          </section>
        )}

        {(visible("subscription") || focus === "subscription") && data && txs && (
          <div id="summary-subscription" ref={subscriptionRef} style={{ order: sectionOrder.indexOf("subscription") + 1 }}>
            <SubscriptionView
              transactions={txs}
              recurrings={data.recurrings}
              categories={data.categories}
              reviews={data.subscriptionReviews}
              today={today}
              showToast={showToast}
              onChanged={onChanged}
              tags={data.tags}
              target={settings.subscriptionTarget}
              allowTags={settings.recordingFields?.tags !== false}
              targetReset={settings.subscriptionTargetReset}
              onTarget={(subscriptionTarget) => onSettingsChange({ ...settings, subscriptionTarget, subscriptionTargetReset: false })}
              onRecordExpense={onRecordSubscriptionExpense}
            />
          </div>
        )}
        <section className="card summary-section" aria-label="表示する項目" style={{ order: SUMMARY_SECTIONS.length + 1 }}>
          <button type="button" className="setting-row" onClick={() => setShowSections((current) => !current)}><span className="setting-label">表示する項目</span><Icon name="chevron-right" size={18} /></button>
          {showSections && <div className="summary-section-choices">
            {sectionOrder.filter(sectionAvailable).map((key) => {
              const label = SUMMARY_SECTIONS.find(([item]) => item === key)?.[1] ?? key;
              return <div key={key} className={`summary-order-row${dropTarget === key ? " drop-target" : ""}`} data-summary-key={key}>
                <button type="button" className="setting-row" aria-pressed={visible(key)} onClick={() => toggleSection(key)}><span className="setting-label">{label}</span><span className="setting-value">{visible(key) ? "オン" : "オフ"}</span></button>
                <button type="button" className="summary-drag-handle" aria-label={`${label}を並べ替える`} onPointerDown={(event) => { draggedSection.current = key; event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={onOrderPointerMove} onPointerUp={onOrderPointerUp} onPointerCancel={() => { draggedSection.current = null; setDropTarget(null); }}>≡</button>
              </div>;
            })}
            <button type="button" className="summary-order-reset" onClick={() => { const next = summarySectionOrder(); sectionOrderRef.current = next; setSectionOrder(next); void onSettingsChange({ ...settings, summarySectionOrder: undefined }); }}>最初の並びに戻す</button>
          </div>}
        </section>
        <div className="fab-space" style={{ order: 11 }} aria-hidden="true" />
      </main>
      <Fab onClick={addEntry} />
      {tabBar}
      {datePicker}
      {adjusting && data?.accounts.find((a) => a.id === adjusting.accountId) && (
        <AdjustSheet account={data.accounts.find((a) => a.id === adjusting.accountId)!} mode={{ kind: "edit", tx: adjusting }} today={today} showToast={showToast} onChanged={onChanged} onClose={() => setAdjusting(null)} />
      )}
      {toast}
    </>
  );
}

/** 分類の一覧（色の点・名前・割合・金額）。押すとその分類の画面へ */
function categoryAmount(rows: readonly CategoryRow[], id: Id | null): number {
  const direct = rows.find((r) => r.id === id);
  if (direct) return direct.amount;
  return rows.flatMap((r) => r.children ?? []).find((r) => r.id === id)?.amount ?? 0;
}

function CategoryList({ rows, onPick, comparisons, periodKind, targets, paydayMonth }: { paydayMonth?: boolean; targets?: ReadonlyMap<Id, number>; rows: readonly CategoryRow[]; onPick: (r: CategoryRow) => void; comparisons?: { previous: CategoryBreakdown } | null; periodKind?: SummaryPeriodKind }) {
  // 差は「前月差（前年差）」の1つだけ（v1.3.0で前年同月差をなくした）
  const differences = (r: CategoryRow) => comparisons && categoryAmount(comparisons.previous.rows, r.id) !== 0 ? `${paydayMonth ? "前の区切りとの差" : periodKind === "month" ? "前月差" : "前年差"} ${formatYen(categoryDifference(r.amount, categoryAmount(comparisons.previous.rows, r.id)))}` : "";
  // 目安は行の下の小さい字（v4.0.0。割合・金額と並べると何の数字か読めなかったため）。目安は月の額なので、月を見ているときだけ
  const targetNote = (r: CategoryRow) => {
    if (!r.id || !targets?.has(r.id) || (periodKind !== undefined && periodKind !== "month")) return "";
    const t = targets.get(r.id)!;
    return r.amount <= t ? `目安 ${formatYen(t)}まで あと${formatYen(t - r.amount)}` : `目安 ${formatYen(t)}を ${formatYen(r.amount - t)} 超えています`;
  };
  return (
    <ul className="list cat-list">
      {rows.map((r) => {
        const diff = differences(r);
        const note = targetNote(r);
        return (
        <li key={r.id ?? r.name}>
          <button type="button" className={`list-row${comparisons || note ? " has-comparison" : ""}`} onClick={() => onPick(r)}>
            <span className="legend-dot" style={{ background: r.color }} />
            <span className="list-main">
              <span className="list-name">{r.name}</span>
            </span>
            <span className="cat-ratio">{percent(r.ratio)}</span>
            <span className="list-amount">{formatYen(r.amount)}</span>
            {(diff || note) && (
              <span className="list-sub cat-comparison">
                {note && <span className={`cat-target${r.amount > targets!.get(r.id!)! ? " over" : ""}`}>{note}</span>}
                {diff && <span>{diff}</span>}
              </span>
            )}
            <Icon name="chevron-right" size={16} />
          </button>
        </li>
        );
      })}
    </ul>
  );
}

/** お金の種類・タグの1行：名前・金額（割合）・細いバー。押せる行は右に › */
function SpendBar({ label, color, amount, ratio, onClick }: { label: string; color: string; amount: number; ratio: number; onClick?: () => void }) {
  const body = (
    <>
      <div className="tag-bar-head">
        <span>
          <span className="legend-dot" style={{ background: color }} />
          {label}
        </span>
        <span className="tag-bar-amount">
          {formatYen(amount)}（{percent(ratio)}）
        </span>
        {onClick && <Icon name="chevron-right" size={16} />}
      </div>
      <div className="hbar">
        <span style={{ width: `${Math.min(100, Math.round(ratio * 100))}%`, background: color }} />
      </div>
    </>
  );
  return (
    <li>
      {onClick ? (
        <button type="button" className="tag-bar-button" onClick={onClick}>
          {body}
        </button>
      ) : (
        <div className="tag-bar-button static">{body}</div>
      )}
    </li>
  );
}

/** 集計の下の段「タグ」：割合のもとの一言、行、重なりの一言 */
function TagBars({ breakdown, rows, onPick }: { breakdown: TagSpendBreakdown; rows: readonly TagSpendRow[]; onPick: (id: Id | null) => void }) {
  if (breakdown.base === 0) return <p className="empty-note">この期間の支出はありません</p>;
  return (
    <>
      <p className="muted small tag-base-note">割合は、控除を除いた支出 {formatYen(breakdown.base)} に対して</p>
      <ul className="tag-bars">
        {rows.map((r) => (
          <SpendBar key={r.id ?? "none"} label={r.name} color={tagRowColor(r)} amount={r.amount} ratio={r.ratio} onClick={() => onPick(r.id)} />
        ))}
      </ul>
      {breakdown.overlap && <p className="muted small tag-overlap-note">1つの明細に複数のタグがあると、合計は100%をこえます</p>}
    </>
  );
}
