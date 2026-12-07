// ゆとりのロジック（画面から切り離した純粋なロジック）。v1.5.0。
// ゆとり = 週の予算の余りが自動で貯まる取り置き。予算の外のお金なので、ゆとりから払った支出は週・月の「使った額」に入らない。
// 週明けに前の週の明細を後から入れることがよくあるため、ゆとりへ移した額は、開くたびに今の明細に合わせ直す。
import { isManualBudget, variableSpent, weekBudgetAmount } from "./budgetLogic.js";
import { fixedCategoryIds } from "./categoryLogic.js";
import type { BudgetSettings, DateSpan } from "./budgetLogic.js";
import { addDays } from "./dateUtils.js";
import { weekStartOf } from "./periodLogic.js";
import { reserveBalances, reserveSpentIn, spendByTx, YUTORI_ID } from "./reserveLogic.js";
import type { Base, BudgetSnapshot, Category, Reserve, ReserveMove, Transaction } from "./types.js";

export { YUTORI_ID };
export const YUTORI_NAME = "ゆとり";
/** 週の余りの出し入れの id の頭 */
export const YUTORI_WEEK_PREFIX = "yutori-week-";

export const YUTORI_INTRO = "週の予算が余ったら、週明けに自動でここへ移ります。まとめ買いや趣味など、好きなことに使えます。";
export const YUTORI_INTRO_AUTO = "入れると、余りを来週の予算に回さず取っておけます。";

export function isYutori(r: Pick<Reserve, "id">): boolean {
  return r.id === YUTORI_ID;
}

export function yutoriWeekMoveId(weekStart: string): string {
  return `${YUTORI_WEEK_PREFIX}${weekStart}`;
}

/** ゆとりを新しく作る。週の余りを自動で入れるのは、自分で決める予算のときだけ初期でオン。超えた週は引かない */
export function newYutori(base: Base, settings: BudgetSettings, today: string): Reserve {
  return {
    ...base,
    id: YUTORI_ID,
    name: YUTORI_NAME,
    repeat: true,
    yutori: { autoWeekSurplus: isManualBudget(settings), subtractOverspend: false, since: today },
  };
}

export interface YutoriContext {
  reserves: readonly Reserve[];
  reserveMoves: readonly ReserveMove[];
  transactions: readonly Transaction[];
  categories: readonly Category[];
  snapshots: readonly BudgetSnapshot[];
  settings: BudgetSettings;
  today: string;
  makeBase: () => Base;
  /** 論理削除する時刻（ISO） */
  now: string;
}

/** 数える対象の週（since 以降に始まり、今日より前に終わった週）。自分で決める予算は7日ずつ、自動は予算の記録がある週 */
export function yutoriWeeks(ctx: Pick<YutoriContext, "snapshots" | "settings" | "today">, since: string): DateSpan[] {
  const { settings: s, today } = ctx;
  const weeks: DateSpan[] = [];
  if (isManualBudget(s)) {
    let start = weekStartOf(since, s.weekStart ?? "monday");
    if (start < since) start = addDays(start, 7);
    for (let i = 0; i < 520 && addDays(start, 6) < today; i++, start = addDays(start, 7)) weeks.push({ start, end: addDays(start, 6) });
    return weeks;
  }
  const seen = new Set<string>();
  for (const b of ctx.snapshots) {
    if (b.deletedAt !== null || b.period !== "week" || b.start < since || b.end >= today || seen.has(b.start)) continue;
    seen.add(b.start);
    weeks.push({ start: b.start, end: b.end });
  }
  return weeks.sort((a, b) => a.start.localeCompare(b.start));
}

export interface YutoriPlan {
  reserves: Reserve[];
  reserveMoves: ReserveMove[];
}

/**
 * 開いたとき（ensureBudgets）に行う、ゆとりの作成と週の余りの同期。書き込むものを返す（なければ空）。
 *  ・ゆとりが無ければ作る（明細が1件もないうちは作らない）
 *  ・autoWeekSurplus が true のとき、週ごとに 余り＝週の予算−使った額：余り＞0 は入れる、余り＜0 かつ subtractOverspend は戻す、それ以外は出し入れなし
 *  ・出し入れは週ごとに1件（id 固定・日付は週の最終日の翌日）。今ある記録と違えば上書き、要らなくなれば論理削除
 *  ・autoWeekSurplus が false のときは何も変えない（作り済みは残す）
 */
export function planYutori(ctx: YutoriContext): YutoriPlan {
  const out: YutoriPlan = { reserves: [], reserveMoves: [] };
  if (ctx.settings.budgetMode === "none") return out;
  let reserve = ctx.reserves.find((r) => r.id === YUTORI_ID);
  if (!reserve) {
    if (!ctx.transactions.some((t) => t.deletedAt === null)) return out;
    reserve = newYutori(ctx.makeBase(), ctx.settings, ctx.today);
    out.reserves.push(reserve);
  }
  const setting = reserve.yutori;
  if (reserve.deletedAt !== null || !setting || !setting.autoWeekSurplus) return out;

  const txs = ctx.transactions.filter((t) => t.deletedAt === null);
  const spent = spendByTx(ctx.reserveMoves);
  const fixed = fixedCategoryIds(ctx.categories);
  const existing = new Map(ctx.reserveMoves.map((m) => [m.id, m]));
  const since = ctx.settings.yutoriResumeFrom && ctx.settings.yutoriResumeFrom > setting.since ? ctx.settings.yutoriResumeFrom : setting.since;
  for (const span of yutoriWeeks(ctx, since)) {
    const budget = weekBudgetAmount(ctx.settings, ctx.snapshots, span);
    if (budget === null) continue;
    const surplus = budget - variableSpent(txs, span, spent, fixed);
    let want: { kind: "assign" | "release"; amount: number } | null = null;
    if (surplus > 0) want = { kind: "assign", amount: surplus };
    else if (surplus < 0 && setting.subtractOverspend) want = { kind: "release", amount: -surplus };

    const id = yutoriWeekMoveId(span.start);
    const date = addDays(span.end, 1);
    const current = existing.get(id);
    if (want) {
      if (current && current.deletedAt === null && current.reserveId === YUTORI_ID && current.kind === want.kind && current.amount === want.amount && current.date === date && current.weekStart === span.start) continue;
      const base: ReserveMove = current ?? { ...ctx.makeBase(), id, reserveId: YUTORI_ID, date, amount: want.amount, kind: want.kind };
      out.reserveMoves.push({ ...base, id, reserveId: YUTORI_ID, date, amount: want.amount, kind: want.kind, weekStart: span.start, deletedAt: null });
    } else if (current && current.deletedAt === null) {
      out.reserveMoves.push({ ...current, deletedAt: ctx.now });
    }
  }
  return out;
}

export type YutoriNotice = { kind: "fill"; amount: number } | { kind: "return"; amount: number };

/**
 * ホームのお知らせ（かんたん表示では出さない）。
 *  ・ゆとりの残高（生の値）が0未満：使える額から埋める（不足分を今日 assign）
 *  ・超えた週を引かない設定で、使える額がマイナスで、ゆとりに残高がある：ゆとりから戻す（min(残高, −使える額) を今日 release）
 */
export function yutoriNotices(reserves: readonly Reserve[], moves: readonly ReserveMove[], usable: number): YutoriNotice[] {
  const reserve = reserves.find((r) => r.id === YUTORI_ID && r.deletedAt === null);
  if (!reserve?.yutori) return [];
  const balance = reserveBalances(moves).get(YUTORI_ID) ?? 0;
  if (balance < 0) return [{ kind: "fill", amount: -balance }];
  if (!reserve.yutori.subtractOverspend && usable < 0 && balance > 0) return [{ kind: "return", amount: Math.min(balance, -usable) }];
  return [];
}

/** 期間の中でゆとりから払った額 */
export function yutoriSpentIn(moves: readonly ReserveMove[], span: DateSpan): number {
  return reserveSpentIn(moves, YUTORI_ID, span);
}

/** 取り置き一覧の並び：ゆとりを一番上に */
export function yutoriFirst<T extends Pick<Reserve, "id">>(list: readonly T[]): T[] {
  return [...list.filter((r) => r.id === YUTORI_ID), ...list.filter((r) => r.id !== YUTORI_ID)];
}

/** 画面に出す設定を直した取り置き（ゆとりの設定だけ差し替える） */
export function withYutoriSetting(reserve: Reserve, patch: Partial<NonNullable<Reserve["yutori"]>>): Reserve {
  if (!reserve.yutori) return reserve;
  return { ...reserve, yutori: { ...reserve.yutori, ...patch } };
}
