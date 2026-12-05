// 分類の整理（画面から切り離した純粋なロジック）
import { byOrder } from "./orderUtils.js";
import type { Category, CategoryKind, CostType, DataSet, Id, Transaction } from "./types.js";

export interface CategoryGroup {
  parent: Category;
  children: Category[]; // order 順。非表示の小分類も含む（論理削除済みは除く）
}

export const COST_TYPE_LABELS: Record<CostType, string> = { fixed: "固定費", variable: "変動費" };
export const COST_TYPE_DESCRIPTIONS: Record<CostType, string> = {
  fixed: "家賃・保険など、毎月ほぼ決まった額",
  variable: "食費・日用品など、使い方で変わる額。予算に数えます",
};

/** お金の種類。無い古いデータは、今までのタグの設定から決める（タグなし→固定費、それ以外→変動費） */
export function costTypeOf(c: Pick<Category, "costType" | "tagMode"> | undefined): CostType {
  if (!c) return "variable";
  return c.costType ?? (c.tagMode === "none" ? "fixed" : "variable");
}

/**
 * 固定費の分類（支出の小分類）の id の集まり。変動費の数え方はこれで決める：支出で、控除でなく、この集まりに入らない分類のもの
 * （分類が無い・分類が見つからない支出は、見えなくならないよう変動費に数える）
 */
export function fixedCategoryIds(categories: readonly Category[]): Set<Id> {
  return new Set(categories.filter((c) => c.kind === "expense" && costTypeOf(c) === "fixed").map((c) => c.id));
}

/** 給料明細の控除から作られた支出か（固定費・変動費のどちらにも入れず「控除」として数える） */
export function isPayrollDeduction(t: Pick<Transaction, "type" | "payrollId">): boolean {
  return t.type === "expense" && !!t.payrollId;
}

/** 大分類ごとに小分類をまとめる（論理削除済みは除く。非表示は残す） */
export function buildGroups(categories: readonly Category[], kind: CategoryKind): CategoryGroup[] {
  const active = categories.filter((c) => c.deletedAt === null && c.kind === kind);
  return active
    .filter((c) => c.parentId === null)
    .sort(byOrder)
    .map((parent) => ({ parent, children: active.filter((c) => c.parentId === parent.id).sort(byOrder) }));
}

/** 同じ大分類（親が null なら大分類どうし）の中で同じ名前があるか。論理削除済みは除く */
export function isDuplicateCategoryName(
  categories: readonly Category[],
  name: string,
  kind: CategoryKind,
  parentId: Id | null,
  excludeId?: Id,
): boolean {
  const n = name.trim();
  return categories.some((c) => c.deletedAt === null && c.id !== excludeId && c.kind === kind && c.parentId === parentId && c.name.trim() === n);
}

/** 同じ親の末尾に付ける order */
export function nextCategoryOrder(categories: readonly Category[], kind: CategoryKind, parentId: Id | null, excludeId?: Id): number {
  const orders = categories.filter((c) => c.deletedAt === null && c.kind === kind && c.parentId === parentId && c.id !== excludeId).map((c) => c.order);
  return orders.length === 0 ? 0 : Math.max(...orders) + 1;
}

/** 小分類を別の大分類へ移した結果。移した先の末尾に並ぶ。移せなければ null（種類違い・大分類でない・移し先が見つからない） */
export function moveToParent(categories: readonly Category[], id: Id, newParentId: Id): Category | null {
  const leaf = categories.find((c) => c.id === id && c.deletedAt === null);
  const parent = categories.find((c) => c.id === newParentId && c.deletedAt === null);
  if (!leaf || !parent || leaf.parentId === null || parent.parentId !== null || parent.kind !== leaf.kind) return null;
  if (leaf.parentId === newParentId) return leaf;
  return { ...leaf, parentId: newParentId, order: nextCategoryOrder(categories, leaf.kind, newParentId, leaf.id) };
}

type UsageData = Pick<DataSet, "transactions" | "recurrings" | "favorites" | "payrolls">;

/** その分類を使っているものの数（論理削除済みを除く） */
export function categoryUsage(categoryId: Id, data: UsageData): number {
  return (
    data.transactions.filter((t) => t.deletedAt === null && t.categoryId === categoryId).length +
    data.recurrings.filter((r) => r.deletedAt === null && r.template.categoryId === categoryId).length +
    data.favorites.filter((f) => f.deletedAt === null && f.template.categoryId === categoryId).length +
    data.payrolls.filter((p) => p.deletedAt === null && p.lines.some((l) => l.kind !== "settlement" && l.categoryId === categoryId)).length
  );
}

export type DeleteCheck = { ok: true } | { ok: false; reason: string; suggestHide: boolean };

/** 削除できるか。大分類は、論理削除されていない小分類（非表示も含む）があるうちは不可。使われているときは非表示を案内する */
export function checkCategoryDelete(category: Category, categories: readonly Category[], data: UsageData): DeleteCheck {
  if (category.parentId === null) {
    const remaining = categories.filter((c) => c.deletedAt === null && c.parentId === category.id).length;
    if (remaining > 0) return { ok: false, reason: "先に小分類を移すか削除してください（非表示の小分類も含みます）", suggestHide: false };
  }
  const used = categoryUsage(category.id, data);
  if (used > 0) return { ok: false, reason: `${used}件の明細などで使っているので削除できません。使わなくなったなら非表示にしてください`, suggestHide: true };
  return { ok: true };
}

/** 新しい小分類のお金の種類の初期値：支出は変動費 */
export function defaultCostTypeForNew(): CostType {
  return "variable";
}

/** 目安の金額として使える値か（空欄＝目安なしは呼び出し側で扱う） */
export function isValidTarget(n: number): boolean {
  return Number.isInteger(n) && n > 0 && n <= 99_999_999;
}

export function childTargetSummary(children: readonly Category[], parentTarget: number | null): { total: number; over: number; showSum: boolean } {
  const total = children.filter((c) => c.deletedAt === null).reduce((sum, c) => sum + (c.monthlyTarget ?? 0), 0);
  return { total, over: parentTarget ? Math.max(0, total - parentTarget) : 0, showSum: !parentTarget && total > 0 };
}

// ---- 分類の目安の一覧（v1.9.0） ----

export interface TargetListGroup {
  parent: Category;
  /** 表示する小分類（非表示は除く） */
  children: Category[];
  /** 小分類の目安の合計（表示する小分類だけ） */
  total: number;
  /** 小分類の合計が大分類の目安を超えた額（超えていなければ0） */
  over: number;
  /** 大分類の目安が空で、小分類に目安があるとき、合計を薄く出す */
  showSum: boolean;
}

/** 目安の一覧の並び：支出の大分類→小分類。非表示の分類は出さない（論理削除済みも除く） */
export function targetListGroups(categories: readonly Category[]): TargetListGroup[] {
  return buildGroups(categories, "expense")
    .filter((g) => !g.parent.hidden)
    .map((g) => {
      const children = g.children.filter((c) => !c.hidden);
      const s = childTargetSummary(children, g.parent.monthlyTarget ?? null);
      return { parent: g.parent, children, total: s.total, over: s.over, showSum: s.showSum };
    });
}

/** 目安を直した分類。空欄・0以下・使えない値は「目安なし」（キーごと消す）。分類の編集でも一覧でも同じ規則で保存する */
export function withMonthlyTarget(category: Category, value: number | null): Category {
  const next: Category = { ...category };
  if (value !== null && isValidTarget(value)) next.monthlyTarget = value;
  else delete next.monthlyTarget;
  return next;
}

/** 分類の画面の、外からの開き方（settingsTarget の categories から）に対する開く先。見つからないときは一覧（null） */
export type CategoryRouteTarget =
  | { page: "group"; parentId: Id | null; exit: true }
  | { page: "leaf"; parentId: Id; leafId: Id | null; exit: true };

export function categoryRouteFor(
  categories: readonly Category[],
  target: { groupId?: Id; leafId?: Id; newLeafIn?: Id; newGroup?: boolean },
): CategoryRouteTarget | null {
  const find = (id: Id) => categories.find((c) => c.id === id && c.deletedAt === null);
  if (target.newGroup) return { page: "group", parentId: null, exit: true };
  if (target.newLeafIn) return find(target.newLeafIn) ? { page: "leaf", parentId: target.newLeafIn, leafId: null, exit: true } : null;
  if (target.leafId) {
    const leaf = find(target.leafId);
    if (leaf?.parentId) return { page: "leaf", parentId: leaf.parentId, leafId: leaf.id, exit: true };
    if (leaf) return { page: "group", parentId: leaf.id, exit: true };
    return null;
  }
  if (target.groupId) return find(target.groupId) ? { page: "group", parentId: target.groupId, exit: true } : null;
  return null;
}
