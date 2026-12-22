// 週の余りのロジック（画面から切り離した純粋なロジック）。v4.9.0（v1.5.0〜v4.8.0 の yutoriLogic.ts を作り直した）。
// 週の余り = 週の予算 − 日々の支出。使える額に残すか、選んだ「目的別のお金」へ移す。
// 週明けに前の週の明細を後から入れることがよくあるため、移した額は、開くたびに今の明細に合わせ直す。
//  ・もう記録がある週は、その記録に書かれた行き先のまま直す（設定が無くても直せる）
//  ・記録が無い週は、その週に効いていた行き先（Settings.weekSurplus の履歴）で決める
//  ・閉じた・削除した行き先の記録は動かさない。自動で新しい枠を作らない
import { isManualBudget, resolvePlans, variableSpent, weekBudgetAmount, findSnapshot } from "./budgetLogic.js";
import type { BudgetSettings, DateSpan } from "./budgetLogic.js";
import { fixedCategoryIds } from "./categoryLogic.js";
import { addDays } from "./dateUtils.js";
import { weekStartOf } from "./periodLogic.js";
import { nextWeekStart, reserveBalances, spendByTx, surplusReserve, weekSurplusAt, weekSurplusHistory, YUTORI_ID } from "./reserveLogic.js";
import type { Base, BudgetSnapshot, Category, Id, Reserve, ReserveMove, Settings, Transaction, WeekSurplusEntry } from "./types.js";

/** 週の余りの出し入れの id の頭（v1.5.0 から変えない。週ごとに1件で、端末をまたいでも二重にならない） */
export const WEEK_MOVE_PREFIX = "yutori-week-";

export function weekMoveId(weekStart: string): string {
  return `${WEEK_MOVE_PREFIX}${weekStart}`;
}

/** 週の余りの出し入れか */
export function isWeekMove(m: Pick<ReserveMove, "id" | "weekStart">): m is ReserveMove & { weekStart: string } {
  return m.weekStart !== undefined && m.id.startsWith(WEEK_MOVE_PREFIX);
}

/** 設定に行き先の履歴が無ければ（v4.8.0 までの設定）、旧「ゆとり」の設定から作って入れる。あればそのまま */
export function migrateWeekSurplus<T extends Settings>(s: T, reserves: readonly Reserve[]): T {
  return s.weekSurplus ? s : { ...s, weekSurplus: weekSurplusHistory(s, reserves) };
}

export interface SurplusChoice {
  /** null＝使える額に残す */
  reserveId: Id | null;
  subtractOverspend: boolean;
}

const choiceOf = (e: WeekSurplusEntry | undefined): SurplusChoice => ({ reserveId: e?.reserveId ?? null, subtractOverspend: e?.reserveId ? e.subtractOverspend : false });

/** 設定の画面に出す行き先：今週に効いているものと、次の週から効くもの */
export function surplusChoices(s: Settings, reserves: readonly Reserve[], today: string): { current: SurplusChoice; next: SurplusChoice; from: string } {
  const history = weekSurplusHistory(s, reserves);
  const from = nextWeekStart(today, s.weekStart);
  return { current: choiceOf(weekSurplusAt(history, weekStartOf(today, s.weekStart))), next: choiceOf(weekSurplusAt(history, from)), from };
}

/** 行き先を変える：次の週から。今週までの分は変えない */
export function withSurplusChoice(s: Settings, reserves: readonly Reserve[], today: string, choice: SurplusChoice): Settings {
  const from = nextWeekStart(today, s.weekStart);
  const kept = weekSurplusHistory(s, reserves).filter((e) => e.from < from);
  const next: WeekSurplusEntry = { from, reserveId: choice.reserveId, subtractOverspend: choice.reserveId !== null && choice.subtractOverspend };
  const before = choiceOf(weekSurplusAt(kept, from));
  const same = before.reserveId === next.reserveId && before.subtractOverspend === next.subtractOverspend;
  return { ...s, weekSurplus: same ? kept : [...kept, next] };
}

/** 閉じたものをまた使う：閉じる前と閉じていた間の週は、開いただけでは動かさない。週の余りは次の週から */
export function reopenReserve(r: Reserve, today: string, weekStart: Settings["weekStart"]): Reserve {
  const next: Reserve = { ...r, weekFixedBefore: nextWeekStart(today, weekStart) };
  delete next.closedAt;
  return next;
}

/** その週の予算。自分で決める予算で、最初の決め方より前に始まった週は、そのときの予算の記録を使う（0円として数えない） */
export function surplusBudget(s: BudgetSettings, snapshots: readonly BudgetSnapshot[], span: DateSpan): number | null {
  if (isManualBudget(s) && span.start < resolvePlans(s)[0].from) return findSnapshot(snapshots, "week", span.start)?.amount ?? null;
  return weekBudgetAmount(s, snapshots, span);
}

export interface WeekSurplusContext {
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

/** 履歴のある期間に始まり、今日より前に終わった週。自分で決める予算は7日ずつ、自動は予算の記録がある週 */
export function finishedWeeks(ctx: Pick<WeekSurplusContext, "snapshots" | "settings" | "today">, since: string): DateSpan[] {
  const { settings: s, today } = ctx;
  const weeks: DateSpan[] = [];
  if (isManualBudget(s)) {
    let start = weekStartOf(since, s.weekStart ?? "monday");
    if (start < since) start = addDays(start, 7);
    for (let i = 0; i < 1040 && addDays(start, 6) < today; i++, start = addDays(start, 7)) weeks.push({ start, end: addDays(start, 6) });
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

export interface WeekSurplusPlan {
  reserves: Reserve[];
  reserveMoves: ReserveMove[];
}

/** 開いたとき（ensureBudgets）に行う、週の余りの同期。書き込むものを返す（なければ空） */
export function planWeekSurplus(ctx: WeekSurplusContext): WeekSurplusPlan {
  const out: WeekSurplusPlan = { reserves: [], reserveMoves: [] };
  if (ctx.settings.budgetMode === "none") return out;
  const reserves = new Map(ctx.reserves.map((r) => [r.id, r]));

  // 旧設定で「週の余りを自動で入れる」がオフだったゆとり：それまでの記録は動かない決まりだったので、そのまま止めておく
  const old = reserves.get(YUTORI_ID);
  if (old && old.deletedAt === null && old.yutori && !old.yutori.autoWeekSurplus && old.weekFixedBefore === undefined) {
    const fixed: Reserve = { ...old, weekFixedBefore: weekStartOf(ctx.today, ctx.settings.weekStart ?? "monday") };
    reserves.set(old.id, fixed);
    out.reserves.push(fixed);
  }

  const history = weekSurplusHistory(ctx.settings, [...reserves.values()]);
  const records = ctx.reserveMoves.filter(isWeekMove);
  const txs = ctx.transactions.filter((t) => t.deletedAt === null);
  const spent = spendByTx(ctx.reserveMoves);
  const fixedCategories = fixedCategoryIds(ctx.categories);

  /** その週に動かしてよい行き先か（閉じた・削除した・止めてある・予算を使わない間は動かさない） */
  const movable = (reserveId: Id, start: string): boolean => {
    const r = reserves.get(reserveId);
    if (!r || r.deletedAt !== null || r.closedAt) return false;
    if (r.weekFixedBefore && start < r.weekFixedBefore) return false;
    return !(ctx.settings.yutoriResumeFrom && start < ctx.settings.yutoriResumeFrom);
  };
  const wanted = (span: DateSpan, budget: number, subtract: boolean): { kind: "assign" | "release"; amount: number } | null => {
    const surplus = budget - variableSpent(txs, span, spent, fixedCategories);
    if (surplus > 0) return { kind: "assign", amount: surplus };
    return surplus < 0 && subtract ? { kind: "release", amount: -surplus } : null;
  };

  // 1. もう記録がある週：記録の行き先のまま、今の明細に合わせる（余りが無くなれば論理削除、戻れば復活）
  for (const m of records) {
    const span = { start: m.weekStart, end: addDays(m.date, -1) };
    if (span.end >= ctx.today || !movable(m.reserveId, span.start)) continue;
    const budget = m.weekBudget ?? surplusBudget(ctx.settings, ctx.snapshots, span);
    if (budget === null) continue;
    const entry = weekSurplusAt(history, span.start);
    const subtract = m.weekSubtract ?? (entry?.reserveId === m.reserveId ? entry.subtractOverspend : m.kind === "release");
    const want = wanted(span, budget, subtract);
    if (want) {
      if (m.deletedAt === null && m.kind === want.kind && m.amount === want.amount) continue;
      out.reserveMoves.push({ ...m, ...want, weekSubtract: subtract, deletedAt: null });
    } else if (m.deletedAt === null) out.reserveMoves.push({ ...m, weekSubtract: subtract, deletedAt: ctx.now });
  }

  // 2. 記録が無い週：その週に効いていた行き先へ。ほかの記録と日が重なる週（週の始まりを変えたときなど）は二重になるので作らない
  if (history.length === 0) return out;
  const spans = records.map((m) => ({ start: m.weekStart, end: addDays(m.date, -1) }));
  const since = history.reduce((a, e) => (e.from < a ? e.from : a), history[0].from);
  for (const span of finishedWeeks(ctx, since)) {
    const entry = weekSurplusAt(history, span.start);
    if (!entry?.reserveId || !movable(entry.reserveId, span.start)) continue;
    if (spans.some((r) => r.start <= span.end && r.end >= span.start)) continue;
    const budget = surplusBudget(ctx.settings, ctx.snapshots, span);
    if (budget === null) continue;
    const want = wanted(span, budget, entry.subtractOverspend);
    if (!want) continue;
    out.reserveMoves.push({ ...ctx.makeBase(), id: weekMoveId(span.start), reserveId: entry.reserveId, date: addDays(span.end, 1), ...want, weekStart: span.start, weekSubtract: entry.subtractOverspend });
  }
  return out;
}

/**
 * 設定を含めずに取り込むとき：週の余りの記録に、元の端末での決め方を書き添える（この端末の設定は変えない）。
 *  ・weekBudget：元の設定での週の予算。この端末の設定で出る額と違うときだけ（違うまま計算し直すと、過去の余りが変わるため）
 *  ・weekSubtract：超えた週に引く設定だったか
 */
export function stampImportedWeeks(
  moves: readonly ReserveMove[],
  source: { settings: Settings; budgetSnapshots: readonly BudgetSnapshot[]; reserves: readonly Reserve[] },
  current: { settings: Settings; budgetSnapshots: readonly BudgetSnapshot[] },
): ReserveMove[] {
  const history = weekSurplusHistory(source.settings, source.reserves);
  return moves.map((m) => {
    if (!isWeekMove(m)) return m;
    const next = { ...m };
    const span = { start: m.weekStart, end: addDays(m.date, -1) };
    if (next.weekBudget === undefined) {
      const origin = surplusBudget(source.settings, source.budgetSnapshots, span);
      if (origin !== null && origin !== surplusBudget(current.settings, current.budgetSnapshots, span)) next.weekBudget = origin;
    }
    const entry = weekSurplusAt(history, span.start);
    if (next.weekSubtract === undefined && entry?.reserveId === m.reserveId) next.weekSubtract = entry.subtractOverspend;
    return next;
  });
}

export interface SurplusNotice {
  kind: "fill" | "return";
  reserveId: Id;
  name: string;
  amount: number;
}

/**
 * ホームのお知らせ（かんたん表示では出さない）。
 *  ・残高（生の値）が0未満のもの：使える額から埋める（週の余りが後から減ったとき）
 *  ・使える額がマイナスで、週の余りの行き先（超えた週を引かない設定）に残高がある：そこから戻す
 */
export function surplusNotices(settings: Settings, reserves: readonly Reserve[], moves: readonly ReserveMove[], usable: number, today: string): SurplusNotice[] {
  const balances = reserveBalances(moves);
  const fills = reserves
    .filter((r) => r.deletedAt === null && !r.closedAt && (balances.get(r.id) ?? 0) < 0)
    .map((r): SurplusNotice => ({ kind: "fill", reserveId: r.id, name: r.name, amount: -(balances.get(r.id) ?? 0) }));
  if (fills.length > 0) return fills;
  const dest = surplusReserve(settings, reserves, today);
  if (!dest || dest.subtractOverspend || usable >= 0) return [];
  const balance = balances.get(dest.reserve.id) ?? 0;
  return balance > 0 ? [{ kind: "return", reserveId: dest.reserve.id, name: dest.reserve.name, amount: Math.min(balance, -usable) }] : [];
}
