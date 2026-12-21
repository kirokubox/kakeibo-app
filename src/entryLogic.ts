// 入力画面のロジック（画面から切り離した純粋なロジック）
import { GROUP_ORDER } from "./accountLogic.js";
import { MAX_AMOUNT } from "./calculator.js";
import { buildGroups, costTypeOf } from "./categoryLogic.js";
import { isYen } from "./money.js";
import { byOrder } from "./orderUtils.js";
import type { Account, Base, Category, CategoryKind, Favorite, Id, Transaction, TransactionTemplate, TxSource, TxType } from "./types.js";
import { applyTagIds, canTag, txTagIds } from "./tagLogic.js";

/** 入力画面の収入・支出で扱う種類（振替は transferLogic の TransferDraft で扱う） */
export type EntryType = "income" | "expense";

export interface EntryDraft {
  type: EntryType;
  date: string;
  accountId: Id | null;
  categoryId: Id | null;
  amount: number | null;
  content: string;
  memo: string;
  /** 付けたタグ（v3.0.0。自分で作るタグ。複数。空＝タグなし） */
  tagIds: Id[];
}

export function emptyDraft(type: EntryType, date: string): EntryDraft {
  return { type, date, accountId: null, categoryId: null, amount: null, content: "", memo: "", tagIds: [] };
}

export function isEntryType(type: TxType): type is EntryType {
  return type === "income" || type === "expense";
}

export function kindOf(type: EntryType): CategoryKind {
  return type;
}

// ---- 資産・分類の選択肢 ----

/** 資産パネルに出す資産：表示中のもの（種類の順→並び順）。いま選んでいる資産は非表示でも出す */
export function selectableAccounts(accounts: readonly Account[], currentId: Id | null): Account[] {
  return accounts
    .filter((a) => a.deletedAt === null && (!a.hidden || a.id === currentId))
    .sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || byOrder(a, b));
}

export function isAccountSelectable(accounts: readonly Account[], id: Id | null | undefined): boolean {
  if (!id) return false;
  return accounts.some((a) => a.id === id && a.deletedAt === null && !a.hidden);
}

export interface CategoryChoiceGroup {
  parent: Category;
  children: Category[];
}

/**
 * 分類パネルに出す大分類と小分類：表示中のものだけ。小分類が0件の大分類は出さない。
 * いま選んでいる小分類は、非表示でも（その親ごと）出す。
 */
export function selectableCategoryGroups(categories: readonly Category[], kind: CategoryKind, currentId: Id | null): CategoryChoiceGroup[] {
  const result: CategoryChoiceGroup[] = [];
  for (const g of buildGroups(categories, kind)) {
    const children = g.children.filter((c) => !c.hidden || c.id === currentId);
    if (children.length === 0) continue;
    if (g.parent.hidden && !children.some((c) => c.id === currentId)) continue;
    result.push({ parent: g.parent, children });
  }
  return result;
}

/** 小分類として選べるか（表示中の小分類で、親も表示中） */
export function isCategorySelectable(categories: readonly Category[], id: Id | null | undefined, kind: CategoryKind): boolean {
  if (!id) return false;
  const c = categories.find((x) => x.id === id && x.deletedAt === null);
  if (!c || c.hidden || c.parentId === null || c.kind !== kind) return false;
  const p = categories.find((x) => x.id === c.parentId && x.deletedAt === null);
  return !!p && !p.hidden;
}

/** 大分類と小分類の名前（見つからなければ null） */
export function categoryNames(categories: readonly Category[], id: Id | undefined | null): { parent: string; child: string } | null {
  if (!id) return null;
  const c = categories.find((x) => x.id === id);
  if (!c) return null;
  const p = c.parentId ? categories.find((x) => x.id === c.parentId) : undefined;
  return { parent: p ? p.name : c.name, child: p ? c.name : "" };
}

// ---- タグ ----

/** タグの付け外し（押すと付く・もう一度押すと外れる。複数付けられる。v3.0.0） */
export function toggleTagId(ids: readonly Id[], id: Id): Id[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

/** 2つのタグの組が同じか（順番は見ない） */
export function sameTagIds(a: readonly Id[], b: readonly Id[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

// ---- 保存できるか ----

export type MissingField = "account" | "category" | "amount";
export type DraftCheck = { ok: true } | { ok: false; field: MissingField; message: string };

export function checkDraft(draft: EntryDraft, categories: readonly Category[], source: TxSource = "manual"): DraftCheck {
  if (!draft.accountId) return { ok: false, field: "account", message: "資産を選んでください" };
  const category = draft.categoryId ? categories.find((c) => c.id === draft.categoryId && c.deletedAt === null) : undefined;
  if (!category || category.parentId === null || category.kind !== kindOf(draft.type)) {
    return { ok: false, field: "category", message: "小分類まで選んでください" };
  }
  if (draft.amount === null || !isYen(draft.amount) || draft.amount <= 0 || draft.amount > MAX_AMOUNT) {
    return { ok: false, field: "amount", message: "金額を入れてください" };
  }
  return { ok: true };
}

// ---- 下書きと取引の変換 ----

export function draftFromTransaction(t: Transaction): EntryDraft | null {
  if (!isEntryType(t.type)) return null;
  return {
    type: t.type,
    date: t.date,
    accountId: t.accountId,
    categoryId: t.categoryId ?? null,
    amount: t.amount,
    content: t.content,
    memo: t.memo,
    tagIds: canTag(t.type) ? txTagIds(t) : [],
  };
}

/** コピーして新しく入力：日付は今日、ほかは同じ */
export function copyDraft(t: Transaction, today: string): EntryDraft | null {
  const d = draftFromTransaction(t);
  return d ? { ...d, date: today } : null;
}

/** 続ける：種類・日付・資産を残し、ほかを空にする。分類の詳細から始めたとき（keepCategoryId）は、その分類も残す */
export function continueDraft(draft: EntryDraft, keepCategoryId: Id | null = null): EntryDraft {
  return { ...emptyDraft(draft.type, draft.date), accountId: draft.accountId, categoryId: keepCategoryId };
}

/**
 * 分類の詳細の＋から入力へ引き継ぐ分類。小分類はそのまま選んだ状態、大分類はその中を開いた状態（小分類は選んでもらう）。
 * 選べない分類（非表示・削除済み・分類なし）は引き継がない
 */
export function categoryContext(categories: readonly Category[], id: Id | null, kind: CategoryKind): { categoryId?: Id; categoryParentId?: Id } {
  if (id === null) return {};
  if (isCategorySelectable(categories, id, kind)) return { categoryId: id };
  return selectableCategoryGroups(categories, kind, null).some((g) => g.parent.id === id) ? { categoryParentId: id } : {};
}

/** 下書き → 取引。existing があれば上書き（作成日時・取り込み元などは残す）。新規は base（id と日時）が必要 */
export function draftToTransaction(draft: EntryDraft, categories: readonly Category[], base: Base, existing?: Transaction): Transaction {
  const t0: Transaction = {
    ...(existing ?? { ...base, source: "manual" as const }),
    type: draft.type,
    date: draft.date,
    amount: draft.amount ?? 0,
    accountId: draft.accountId ?? "",
    categoryId: draft.categoryId ?? undefined,
    content: draft.content.trim(),
    memo: draft.memo.trim(),
  };
  const t = applyTagIds(t0, draft.type, draft.tagIds); // 古い tag は消し、支出なら tagIds（v3.0.0）
  if (t.categoryId === undefined) delete t.categoryId;
  // 振替から種類を替えたときに、振替だけの項目を残さない
  delete t.toAccountId;
  delete t.fee;
  return t;
}

// ---- よく使う入力 ----

/** 下書き → ひな形。金額が空なら 0、資産が空なら "" で持つ（呼び出したときに空として扱う） */
export function draftToTemplate(draft: EntryDraft): TransactionTemplate {
  const t: TransactionTemplate = {
    type: draft.type,
    amount: draft.amount ?? 0,
    accountId: draft.accountId ?? "",
    content: draft.content.trim(),
    memo: draft.memo.trim(),
  };
  if (draft.categoryId) t.categoryId = draft.categoryId;
  return applyTagIds(t, draft.type, draft.tagIds); // タグなしは持たない
}

export function nextFavoriteOrder(favorites: readonly Favorite[]): number {
  const orders = favorites.filter((f) => f.deletedAt === null).map((f) => f.order);
  return orders.length === 0 ? 0 : Math.max(...orders) + 1;
}

/** 一覧から呼び出せるか（収入・支出・振替。残高修正のひな形はない） */
export function isFavoriteCallable(template: TransactionTemplate): boolean {
  return isEntryType(template.type) || template.type === "transfer";
}

/** ひな形の資産・分類が、いま選べない状態か */
export function favoriteProblems(
  template: TransactionTemplate,
  accounts: readonly Account[],
  categories: readonly Category[],
): { account: boolean; category: boolean } {
  const type = isEntryType(template.type) ? template.type : "expense";
  if (template.type === "transfer") {
    // 振替は分類がない。出金か入金のどちらかが選べないときは「資産を選び直してください」
    return { account: !isAccountSelectable(accounts, template.accountId) || !isAccountSelectable(accounts, template.toAccountId), category: false };
  }
  return {
    account: !isAccountSelectable(accounts, template.accountId),
    category: !isCategorySelectable(categories, template.categoryId, kindOf(type)),
  };
}

export type RecallFocus = "account" | "category" | "amount";

/**
 * よく使う入力の呼び出し：種類・資産・分類・金額・内容・タグ・メモを今の下書きへ入れる（日付は今のまま）。
 * 資産・分類が使えないときはその項目を空にして、そのパネルを開く。それ以外は金額のテンキー。
 */
export function recallFavorite(
  template: TransactionTemplate,
  current: EntryDraft,
  accounts: readonly Account[],
  categories: readonly Category[],
): { draft: EntryDraft; focus: RecallFocus } | null {
  if (!isEntryType(template.type)) return null;
  const problems = favoriteProblems(template, accounts, categories);
  const draft: EntryDraft = {
    type: template.type,
    date: current.date,
    accountId: problems.account ? null : template.accountId,
    categoryId: problems.category ? null : (template.categoryId ?? null),
    amount: template.amount > 0 ? template.amount : null,
    content: template.content,
    memo: template.memo,
    tagIds: canTag(template.type) ? txTagIds(template) : [],
  };
  return { draft, focus: problems.account ? "account" : problems.category ? "category" : "amount" };
}

// ---- 前回の分類・資産・タグ ----

export interface LastUsage {
  categoryId?: Id;
  accountId: Id;
  /** 前回付けたタグ（古い tag の読み替えを含む） */
  tagIds?: Id[];
}

export interface UsageHint {
  categoryId: Id | null;
  accountId: Id | null;
  tagIds: Id[];
}

/**
 * 内容を決めたあとに出す「前回：…［合わせる］」の中身。
 * いま選べない資産・分類は提案に含めず（いまの値のまま）、今の下書きと同じなら null。
 */
export function usageHint(
  last: LastUsage | null,
  draft: EntryDraft,
  accounts: readonly Account[],
  categories: readonly Category[],
): UsageHint | null {
  if (!last) return null;
  const accountId = isAccountSelectable(accounts, last.accountId) ? last.accountId : draft.accountId;
  const categoryOk = isCategorySelectable(categories, last.categoryId, kindOf(draft.type));
  const categoryId = categoryOk ? (last.categoryId ?? null) : draft.categoryId;
  const tagIds = canTag(draft.type) && last.tagIds && last.tagIds.length > 0 ? [...last.tagIds] : draft.tagIds;
  if (accountId === draft.accountId && categoryId === draft.categoryId && sameTagIds(tagIds, draft.tagIds)) return null;
  return { categoryId, accountId, tagIds };
}

/** 「合わせる」：提案を下書きへ入れる */
export function applyHint(draft: EntryDraft, hint: UsageHint): EntryDraft {
  return { ...draft, accountId: hint.accountId, categoryId: hint.categoryId, tagIds: hint.tagIds };
}
