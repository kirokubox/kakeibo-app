// 予算の読み書き（画面側）。予算を決める処理は呼ばれた順に1つずつ動かし、同じ期間の予算を二重に作らない
import { useCallback, useEffect, useRef, useState } from "react";
import { planBudgets, planRecalcMonth, planRecalcWeek } from "./budgetLogic";
import type { BudgetContext } from "./budgetLogic";
import type { OutlookData } from "./outlookLogic";
import { getAll, newBase, saveStores } from "./storage";
import { planWeekSurplus } from "./weekSurplusLogic";
import { closedReleases } from "./reserveLogic";
import { syncRefundStore } from "./refundStore";
import type { BudgetSnapshot, CardStatement, PlannedIncome, Settings, SubscriptionReview } from "./types";

/** 使える額・予算・見通しに必要なデータ一式（論理削除したものも含む） */
export interface BudgetBundle extends OutlookData {
  budgetSnapshots: BudgetSnapshot[];
  subscriptionReviews: SubscriptionReview[];
  plannedIncomes: PlannedIncome[];
  cardStatements: CardStatement[];
}

export async function loadBudgetBundle(): Promise<BudgetBundle> {
  const [accounts, categories, transactions, recurrings, payrolls, reserves, reserveMoves, plannedExpenses, budgetSnapshots, subscriptionReviews, plannedIncomes, cardStatements] = await Promise.all([
    getAll("accounts"),
    getAll("categories"),
    getAll("transactions"),
    getAll("recurrings"),
    getAll("payrolls"),
    getAll("reserves"),
    getAll("reserveMoves"),
    getAll("plannedExpenses"),
    getAll("budgetSnapshots"),
    getAll("subscriptionReviews"),
    getAll("plannedIncomes"),
    getAll("cardStatements"),
  ]);
  return { accounts, categories, transactions, recurrings, payrolls, reserves, reserveMoves, plannedExpenses, budgetSnapshots, subscriptionReviews, plannedIncomes, cardStatements };
}

let chain: Promise<unknown> = Promise.resolve();

function serialized<T>(job: () => Promise<T>): Promise<T> {
  const run = chain.then(job);
  chain = run.catch(() => undefined);
  return run;
}

async function contextOf(settings: Settings, today: string): Promise<BudgetContext> {
  const b = await loadBudgetBundle();
  return { data: b, snapshots: b.budgetSnapshots, settings, today, makeBase: () => newBase(), nowMs: Date.now() };
}

/** まだ決まっていない今週・今月の予算を決める(アプリを開いたとき・戻ったとき・日付が変わったとき)。書き込んだ件数を返す */
export function ensureBudgets(settings: Settings, today: string): Promise<number> {
  return serialized(async () => {
    // 返品・キャンセルの返金の結びをそろえてから数える（v3.9.0）
    const refunds = await syncRefundStore();
    const ctx = await contextOf(settings, today);
    const written = planBudgets(ctx);
    // 週の余りの同期（予算を決めたあとの記録を見て数える。後から入れた明細にも追いつく）
    const known = new Map(ctx.snapshots.map((b) => [b.id, b]));
    for (const b of written) known.set(b.id, b);
    const surplus = planWeekSurplus({
      reserves: ctx.data.reserves,
      reserveMoves: ctx.data.reserveMoves,
      transactions: ctx.data.transactions,
      categories: ctx.data.categories,
      snapshots: [...known.values()],
      settings,
      today,
      makeBase: ctx.makeBase,
      now: new Date().toISOString(),
    });
    // 閉じた取り置きに残っているお金は、使える額へ戻す（v3.7.0）
    const released = closedReleases(ctx.data.reserves, ctx.data.reserveMoves, today, ctx.makeBase);
    const count = refunds + written.length + surplus.reserves.length + surplus.reserveMoves.length + released.length;
    if (count - refunds > 0) await saveStores({ budgetSnapshots: written, reserves: surplus.reserves, reserveMoves: [...surplus.reserveMoves, ...released] });
    return count;
  });
}

/** 今の額で決め直す */
export function recalcBudget(kind: "week" | "month", settings: Settings, today: string): Promise<void> {
  return serialized(async () => {
    const ctx = await contextOf(settings, today);
    const written = kind === "week" ? planRecalcWeek(ctx) : planRecalcMonth(ctx);
    await saveStores({ budgetSnapshots: written });
  });
}

export interface BundleState {
  bundle: BudgetBundle | null;
  error: string;
}

/** 使える額・予算・見通しのデータを読む。version が変わったら読み直す。ensure を渡すと、読む前に予算を決める */
export function useBudgetBundle(version: number, ensure?: { settings: Settings; today: string }): BundleState & { reload: () => void } {
  const [state, setState] = useState<BundleState>({ bundle: null, error: "" });
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  const settings = ensure?.settings;
  const today = ensure?.today;
  useEffect(() => {
    const my = ++seq.current;
    (async () => {
      try {
        if (settings && today) await ensureBudgets(settings, today);
        const bundle = await loadBudgetBundle();
        if (my === seq.current) setState({ bundle, error: "" });
      } catch (e) {
        if (my === seq.current) setState((s) => ({ ...s, error: e instanceof Error ? e.message : "データを開けませんでした" }));
      }
    })();
  }, [version, tick, settings, today]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}
