// 予算を「日ごとの額」で持つ（v1.5.0）。画面から切り離した純粋なロジック。
// 正本：05_開発・Webアプリ/60_改善の回/2026-12-04_予算の仕組みの見直し/01_実装指示_v1.5.0.md §1
//   週の予算＝その週の日の額の合計、月の予算＝区切りの日の額の合計。plans に from を足すだけなので、変えた日より前は変わらない
import { weekdayOf } from "./dateUtils.js";
import { isHoliday } from "./holidays.js";
import type { BudgetPlanEntry, BudgetRule, DayType } from "./types.js";

interface Span {
  start: string;
  end: string;
}

/** 旧設定（manual＋monthlyBudget、plans なし）を、区切りの合計として扱うときの from（すべての日に効く） */
export const LEGACY_PLAN_FROM = "0000-01-01";

/** 日の種類の初期の id（初期は仕事日・休日の2つ） */
export const WORK_TYPE_ID = "work";
export const OFF_TYPE_ID = "off";

export interface DayBudgetEnv {
  /** from の古い順でなくてもよい（ruleAt は一番新しい from を探す） */
  plans: readonly BudgetPlanEntry[];
  /** 日付 → DayType.id */
  overrides?: Readonly<Record<string, string>>;
  /** その日を含む区切り（月の予算の区切り） */
  periodOf: (date: string) => Span;
  /** 祝日の判定（省略は holidays.ts） */
  isHoliday?: (date: string) => boolean;
}

function diffDays(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

function addOne(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + 1));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** その日に効いている予算の決め方（from <= date のうち一番新しい項目）。なければ null（その日は予算なし＝0） */
export function ruleAt(plans: readonly BudgetPlanEntry[], date: string): BudgetRule | null {
  let best: BudgetPlanEntry | null = null;
  for (const p of plans) {
    if (p.from <= date && (best === null || p.from >= best.from)) best = p;
  }
  return best ? best.rule : null;
}

/** 曜日の番号（0=月〜6=日） */
export function weekdayIndexMonFirst(date: string): number {
  return (weekdayOf(date) + 6) % 7;
}

/**
 * その日の日の種類の id。「日の種類ごと」のとき以外は null。
 * 上書き（シフト・有休・休日出勤の付け替え）があればそれ。なければ決め方：
 *  曜日＝祝日で holidayType があればそれ、なければ曜日どおり／周期＝始まりの日からの日数 mod 長さ（始まりより前の日も負の剰余で回す）
 */
export function dayTypeOf(rule: BudgetRule | null, overrides: Readonly<Record<string, string>> | undefined, date: string, holiday: (date: string) => boolean = isHoliday): string | null {
  if (!rule || rule.kind !== "dayTypes") return null;
  const over = overrides?.[date];
  if (over !== undefined) return over;
  const pattern = rule.pattern;
  if (pattern.kind === "weekday") {
    if (pattern.holidayType !== undefined && holiday(date)) return pattern.holidayType;
    return pattern.byWeekday[weekdayIndexMonFirst(date)] ?? null;
  }
  const n = pattern.sequence.length;
  if (n === 0) return null;
  const i = ((diffDays(pattern.start, date) % n) + n) % n;
  return pattern.sequence[i] ?? null;
}

/** その日の日の額。予算の決め方がなければ0 */
export function dayAmountOn(env: DayBudgetEnv, date: string): number {
  const rule = ruleAt(env.plans, date);
  if (!rule) return 0;
  if (rule.kind === "perDay") return rule.amount;
  if (rule.kind === "dayTypes") {
    const id = dayTypeOf(rule, env.overrides, date, env.isHoliday);
    return rule.types.find((t) => t.id === id)?.amount ?? 0;
  }
  // 区切りの合計：区切りの日数 n、区切りの何日目 i（0始まり）で floor(A*(i+1)/n) − floor(A*i/n)（区切りの合計がちょうど A になる）
  const span = env.periodOf(date);
  const n = diffDays(span.start, span.end) + 1;
  const i = diffDays(span.start, date);
  return Math.floor((rule.amount * (i + 1)) / n) - Math.floor((rule.amount * i) / n);
}

/** 期間の日の額の合計（週の予算＝その週、月の予算＝区切りの全部の日） */
export function budgetForRange(env: DayBudgetEnv, span: Span): number {
  let sum = 0;
  for (let d = span.start; d <= span.end; d = addOne(d)) sum += dayAmountOn(env, d);
  return sum;
}

/** 予算の決め方を足す：同じ from があれば置き換え、from より後の項目は消す（古い順で返す） */
export function withPlan(plans: readonly BudgetPlanEntry[], entry: BudgetPlanEntry): BudgetPlanEntry[] {
  return [...plans.filter((p) => p.from < entry.from), entry].sort((a, b) => a.from.localeCompare(b.from));
}

/** 初期の日の種類 */
export function defaultDayTypes(): DayType[] {
  return [
    { id: WORK_TYPE_ID, name: "仕事日", amount: 0 },
    { id: OFF_TYPE_ID, name: "休日", amount: 0 },
  ];
}

/** 初期の曜日の割り当て（月〜金＝仕事日、土日＝休日） */
export function defaultByWeekday(): string[] {
  return [WORK_TYPE_ID, WORK_TYPE_ID, WORK_TYPE_ID, WORK_TYPE_ID, WORK_TYPE_ID, OFF_TYPE_ID, OFF_TYPE_ID];
}

/** 周期（仕事日◯日・休日◯日）から並びを作る */
export function cycleSequence(workDays: number, offDays: number): string[] {
  return [...Array<string>(Math.max(0, workDays)).fill(WORK_TYPE_ID), ...Array<string>(Math.max(0, offDays)).fill(OFF_TYPE_ID)];
}
