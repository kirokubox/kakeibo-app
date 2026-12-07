// サブスク見直しのロジック（画面から切り離した純粋なロジック）。
// 対象：サブスクの分類（サブスク＞サブスク。v0.8.0 までの固定費＞サブスクも）の支出。内容ごとにまとめ、3か月に1回「続ける／やめる」を記録する。
import { daysBetween } from "./budgetLogic.js";
import { addDays, toDateKey } from "./dateUtils.js";
import { nextOccurrence } from "./recurrence.js";
import { addMonths, monthRange } from "./periodLogic.js";
import { seedCategoryId } from "./seedCategories.js";
import { normalizeText } from "./searchLogic.js";
import { txTagIds } from "./tagLogic.js";
import type { Base, Category, Id, Recurring, SubscriptionDecision, SubscriptionReview, SubscriptionReviewItem, SubscriptionTarget, TagDef, Transaction } from "./types.js";

/** 初期分類「サブスク＞サブスク」のID（一般向けの初期分類）。本人が名前を変えても同じIDで判定する */
export const SUBSCRIPTION_CATEGORY_ID = seedCategoryId("expense", "サブスク", "サブスク");
/**
 * サブスクとみなす分類のID。一般向けの初期分類のほかに、v0.8.0 までの初期分類（固定費＞サブスク）のIDも数える
 * （すでにその分類で記録している端末と、本人用の初期データを読み込んだ端末のため）。
 */
export const SUBSCRIPTION_CATEGORY_IDS: readonly string[] = [SUBSCRIPTION_CATEGORY_ID, seedCategoryId("expense", "固定費", "サブスク")];
/** 最後の見直しから、お知らせまでの日数 */
export const REVIEW_INTERVAL_DAYS = 90;

/** 内容をまとめる鍵（全角半角・かなの違い・前後の空白は同じ扱い） */
export function subscriptionKey(content: string): string {
  return normalizeText(content.trim());
}

export interface SubscriptionSummary {
  /** 内容の鍵（「続ける／やめる」の記録はこれで引く） */
  key: string;
  /** 一覧の1行の目印（v1.4.0）。繰り返しから作った明細は繰り返しの単位、それ以外は内容の単位 */
  groupId: string;
  /** 繰り返しから作った明細のまとまり（v1.4.0）。「やめる」でこの繰り返しを終わりにする */
  recurringId?: Id;
  /** 繰り返しの次の予定日（終わっていない繰り返しだけ） */
  nextDate?: string;
  /** 一覧に出す名前（いちばん新しい支払いの内容） */
  content: string;
  /** 直近の金額 */
  amount: number;
  lastDate: string;
  firstDate: string;
  count: number;
  /** 直近の支払いが毎月続いている */
  monthly: boolean;
  /** 直近の支払いの分類（やめるときに、同じ分類の繰り返しを探す） */
  categoryId?: Id;
}

export const DEFAULT_SUBSCRIPTION_TARGET: SubscriptionTarget = { kind: "categories", ids: [...SUBSCRIPTION_CATEGORY_IDS] };

type SubscriptionExpense = Pick<Transaction, "type" | "categoryId" | "tag" | "tagIds">;

export function subscriptionMatcher(target: SubscriptionTarget = DEFAULT_SUBSCRIPTION_TARGET, categories: readonly Category[] = [], tags: readonly TagDef[] = []) {
  if (target.kind === "tag" && tags.some((tag) => tag.id === target.id && tag.deletedAt === null)) {
    return (expense: SubscriptionExpense) => expense.type === "expense" && txTagIds(expense).includes(target.id);
  }
  const ids = new Set(target.kind === "categories" ? target.ids : SUBSCRIPTION_CATEGORY_IDS);
  for (const category of categories) {
    if (category.deletedAt === null && category.parentId && ids.has(category.parentId)) ids.add(category.id);
  }
  return (expense: SubscriptionExpense) => expense.type === "expense" && expense.categoryId !== undefined && ids.has(expense.categoryId);
}

const defaultMatch = subscriptionMatcher();

export function nextSubscriptionPayment(lastDate: string, today: string, nextDate?: string): string {
  if (nextDate) return nextDate;
  const base = lastDate || today;
  const month = addMonths(base.slice(0, 7), 1);
  const next = month + base.slice(7);
  return next > monthRange(month).end ? monthRange(month).end : next;
}

export function cancellationChecks(reviews: readonly SubscriptionReview[]) {
  const latest = new Map<string, { review: SubscriptionReview; item: SubscriptionReviewItem }>();
  for (const review of reviews.filter((r) => r.deletedAt === null).sort((a, b) => a.reviewedAt.localeCompare(b.reviewedAt) || a.createdAt.localeCompare(b.createdAt))) {
    for (const item of review.items) latest.set(subscriptionKey(item.content), { review, item });
  }
  return [...latest.values()].filter(({ item }) => item.decision === "cancel" && item.cancellation);
}

function byDateAsc(a: Transaction, b: Transaction): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1;
}

/** 直近の支払いの月が、とぎれず続いているか（直近3回まで見る。1回だけは毎月とは言えない） */
function isMonthly(dates: readonly string[]): boolean {
  const months = [...new Set(dates.map((d) => d.slice(0, 7)))].sort();
  const recent = months.slice(-3);
  if (recent.length < 2) return false;
  for (let i = 1; i < recent.length; i++) if (addMonths(recent[i - 1], 1) !== recent[i]) return false;
  return true;
}

/**
 * サブスクの分類の明細をまとめる。最後に払った日が新しい順。
 * v1.4.0：繰り返しから作った明細（`recurringId`）は内容の文字ではなく繰り返しの単位でまとめる。
 * サブスクの分類の繰り返しで、まだ明細が無いもの（これから払う）も入れる（recurrings と today を渡したとき）。
 */
export function summarizeSubscriptions(txs: readonly Transaction[], recurrings: readonly Recurring[] = [], today?: string, match = defaultMatch): SubscriptionSummary[] {
  const groups = new Map<string, Transaction[]>();
  for (const t of txs) {
    if (t.deletedAt !== null || !match(t)) continue;
    const groupId = t.recurringId ? `rec:${t.recurringId}` : `content:${subscriptionKey(t.content)}`;
    const list = groups.get(groupId);
    if (list) list.push(t);
    else groups.set(groupId, [t]);
  }
  const recById = new Map(recurrings.filter((r) => r.deletedAt === null).map((r) => [r.id, r]));
  const nextOf = (id: Id | undefined) => {
    const r = id ? recById.get(id) : undefined;
    return r && today ? nextOccurrence(r, today)?.date : undefined;
  };
  const out: SubscriptionSummary[] = [];
  for (const [groupId, list] of groups) {
    list.sort(byDateAsc);
    const last = list[list.length - 1];
    const recurringId = groupId.startsWith("rec:") ? groupId.slice(4) : undefined;
    const nextDate = nextOf(recurringId);
    out.push({
      key: subscriptionKey(last.content),
      groupId,
      ...(recurringId ? { recurringId } : {}),
      ...(nextDate ? { nextDate } : {}),
      content: last.content.trim() || "（内容なし）",
      amount: last.amount,
      lastDate: last.date,
      firstDate: list[0].date,
      count: list.length,
      monthly: isMonthly(list.map((t) => t.date)),
      ...(last.categoryId ? { categoryId: last.categoryId } : {}),
    });
  }
  if (today) {
    for (const r of recurrings) {
      if ((r.deletedAt !== null || !match(r.template)) || groups.has(`rec:${r.id}`)) continue;
      const next = nextOccurrence(r, today);
      if (!next) continue;
      out.push({
        key: subscriptionKey(r.template.content),
        groupId: `rec:${r.id}`,
        recurringId: r.id,
        nextDate: next.date,
        content: r.template.content.trim() || "（内容なし）",
        amount: r.template.amount,
        lastDate: "",
        firstDate: "",
        count: 0,
        monthly: r.rule.every === "month",
        ...(r.template.categoryId ? { categoryId: r.template.categoryId } : {}),
      });
    }
  }
  return out.sort((a, b) => (a.lastDate < b.lastDate ? 1 : a.lastDate > b.lastDate ? -1 : a.key < b.key ? -1 : 1));
}

// ---- 見直しの記録 ----

export interface LatestDecision {
  decision: SubscriptionDecision;
  reviewedAt: string;
  amount: number;
}

/** 内容ごとの、いちばん新しい「続ける／やめる」 */
export function latestDecisions(reviews: readonly SubscriptionReview[]): Map<string, LatestDecision> {
  const out = new Map<string, LatestDecision>();
  const sorted = reviews.filter((r) => r.deletedAt === null).sort((a, b) => (a.reviewedAt < b.reviewedAt ? -1 : a.reviewedAt > b.reviewedAt ? 1 : a.createdAt < b.createdAt ? -1 : 1));
  for (const r of sorted) for (const it of r.items) out.set(subscriptionKey(it.content), { decision: it.decision, reviewedAt: r.reviewedAt, amount: it.amount });
  return out;
}

/**
 * 「続ける／やめる」を押した記録。その日の見直しがすでにあれば、同じ内容の選びを入れ替えて足す（1日の見直しは1件にまとまる）。
 * 返すのは保存する1件。
 */
export function recordDecision(
  reviews: readonly SubscriptionReview[],
  today: string,
  item: SubscriptionReviewItem,
  makeBase: () => Base,
): SubscriptionReview {
  const key = subscriptionKey(item.content);
  const same = reviews.find((r) => r.deletedAt === null && r.reviewedAt === today);
  if (same) {
    return { ...same, items: [...same.items.filter((i) => subscriptionKey(i.content) !== key), item] };
  }
  return { ...makeBase(), reviewedAt: today, items: [item] };
}

// ---- 時期の判定 ----

/** 最後に見直した日。まだなら null */
export function lastReviewDate(reviews: readonly SubscriptionReview[]): string | null {
  let last: string | null = null;
  for (const r of reviews) if (r.deletedAt === null && (last === null || r.reviewedAt > last)) last = r.reviewedAt;
  return last;
}

/**
 * アプリを使い始めた日：自分で入れた（取り込みではない）明細のうち、いちばん古い作成日。
 * 取り込んだ明細は昔の作成日を持つので数えない。まだなければ null。
 */
export function usageStartDate(txs: readonly Transaction[]): string | null {
  let first: string | null = null;
  for (const t of txs) {
    if (t.deletedAt !== null || t.source === "import") continue;
    if (first === null || t.createdAt < first) first = t.createdAt;
  }
  if (first === null) return null;
  const d = new Date(first);
  return Number.isNaN(d.getTime()) ? null : toDateKey(d);
}

/**
 * ホームのお知らせを出すか：最後の見直しから90日。初回は使い始めて90日後。
 * 見直す対象（サブスクの明細）がなければ出さない。
 */
export function isReviewDue(reviews: readonly SubscriptionReview[], txs: readonly Transaction[], today: string, match = defaultMatch): boolean {
  if (!txs.some((t) => t.deletedAt === null && match(t))) return false;
  const base = lastReviewDate(reviews) ?? usageStartDate(txs);
  if (base === null) return false;
  return daysBetween(base, today) >= REVIEW_INTERVAL_DAYS;
}

export interface ContinuedCancel {
  key: string;
  content: string;
  decidedAt: string;
  /** やめると決めたあとの、最後の支払いの日 */
  lastDate: string;
}

/** 「やめる」にしたのに、その日より後も支払いが出ている内容（解約忘れに気づくため） */
export function continuedAfterCancel(reviews: readonly SubscriptionReview[], txs: readonly Transaction[], match = defaultMatch): ContinuedCancel[] {
  const decisions = latestDecisions(reviews);
  const out: ContinuedCancel[] = [];
  for (const s of summarizeSubscriptions(txs.filter((t) => !t.recurringId && t.source !== "recurring"), [], undefined, match)) {
    const d = decisions.get(s.key);
    if (d && d.decision === "cancel" && s.lastDate !== "" && s.lastDate > d.reviewedAt) out.push({ key: s.key, content: s.content, decidedAt: d.reviewedAt, lastDate: s.lastDate });
  }
  return out;
}

/** 最近は払っていない（この日数より前が最後の支払い）。やめたあとなど */
export const STALE_DAYS = 45;
export function isStale(lastDate: string, today: string): boolean {
  return daysBetween(lastDate, today) > STALE_DAYS;
}

/** 毎月続いているものの金額の合計（やめると記録したもの・最近は払っていないものは除く）。一覧の上に出す目安 */
export function monthlyTotal(summaries: readonly SubscriptionSummary[], decisions: ReadonlyMap<string, LatestDecision>, today: string): number {
  let sum = 0;
  for (const s of summaries) {
    const d = decisions.get(s.key);
    // まだ明細の無い繰り返し（lastDate が空）は、これから払うので「最近は払っていない」にしない
    const stale = s.lastDate === "" ? !s.nextDate : isStale(s.lastDate, today);
    if (s.monthly && !stale && !(d && d.decision === "cancel")) sum += s.amount;
  }
  return sum;
}

// ---- 「やめる」で繰り返しを終わりにする（改善2） ----

/**
 * 「やめる」を押した内容と同じ繰り返し：同じ内容（前後の空白・全角半角を無視して一致）で、同じ分類の、支出で、終わっていないもの。
 * 終わっていない＝終わりの日がない、またはこれから作る予定がまだある。
 */
export function findMatchingRecurrings(recurrings: readonly Recurring[], content: string, categoryId: Id | undefined, today: string): Recurring[] {
  const key = subscriptionKey(content);
  return recurrings.filter((r) => {
    if (r.deletedAt !== null || r.template.type !== "expense") return false;
    if (subscriptionKey(r.template.content) !== key) return false;
    if (categoryId !== undefined && r.template.categoryId !== categoryId) return false;
    return nextOccurrence(r, today) !== null;
  });
}

/** 繰り返しを終わりにする：終わりの日＝次の予定日の前日（作り済みの明細は残す）。もう予定がなければ null */
export function endRecurringBeforeNext(rec: Recurring, today: string): Recurring | null {
  const next = nextOccurrence(rec, today);
  if (!next) return null;
  return { ...rec, endDate: addDays(next.date, -1) };
}

// ---- 一覧に出すもの（v1.4.0） ----

/** 最後の支払いからこの月数以上たったものは一覧から外す */
export const ACTIVE_MONTHS = 3;

/**
 * 今払っているものだけ（v1.4.0）。データは消さない（明細はずっと残る）。外すもの：
 * - 「やめる」にしたもの（やめたのに支払いが続いているものは、気づけるよう出したまま）
 * - 最後の支払いから3か月以上たったもの（終わっていない繰り返しがあるものは出す）
 */
export function activeSubscriptions(summaries: readonly SubscriptionSummary[], decisions: ReadonlyMap<string, LatestDecision>, continuedKeys: ReadonlySet<string>, today: string): SubscriptionSummary[] {
  const cutoff = `${addMonths(today.slice(0, 7), -ACTIVE_MONTHS)}-${today.slice(8, 10)}`;
  return summaries.filter((s) => {
    const d = decisions.get(s.key);
    if (d && d.decision === "cancel" && !continuedKeys.has(s.key)) return false;
    if (s.nextDate) return true;
    return s.lastDate !== "" && s.lastDate > cutoff;
  });
}
