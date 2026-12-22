// 予定出費のロジック（画面から切り離した純粋なロジック）。
// 予定出費 = 月が決まっている先の出費（旅行・車検など）。取り置きと結ぶと、取り置き済みの額を引いた「足りない額」だけが決まった出費になる。
import { addMonths, isMonthKey } from "./dateUtils.js";
import { isYen } from "./money.js";
import type { Base, Id, PlannedExpense, PlannedIncome, PlannedPartial, Reserve, Transaction } from "./types.js";

/** 済みか（済みの判定は doneAt） */
export function isPlannedDone(p: Pick<PlannedExpense, "doneAt">): boolean {
  return p.doneAt !== undefined;
}

export interface PlannedDraft {
  name: string;
  month: string;
  amount: number | null;
  /** 繰り返しの間隔（月）。無い・null＝繰り返さない */
  repeatMonths?: number | null;
}

/** 保存前のチェック。エラーの文章（なければ null） */
export function validatePlannedDraft(d: PlannedDraft): string | null {
  if (d.name.trim() === "") return "名前を入れてください";
  if (!isMonthKey(d.month)) return "月を 2027-03 の形で入れてください";
  if (d.amount === null || !isYen(d.amount) || d.amount <= 0) return "金額を1円以上で入れてください";
  if (d.repeatMonths !== undefined && d.repeatMonths !== null && !(isRepeatMonths(d.repeatMonths) && d.repeatMonths <= 36)) return "繰り返しの間隔を1〜36か月で入れてください";
  return null;
}

export interface PlannedStatus {
  /** 取り置き済み（結んだ取り置きの残高から充てた額） */
  covered: number;
  /** 足りない額 */
  shortfall: number;
}

/** 一覧の並び：月の順、同じ月は作った順 */
/** 一覧に出す予定出費（v1.4.0）：済みのものは、その月が終わったら出さない（データは消さない。明細は残る） */
export function visiblePlanned<T extends PlannedExpense>(list: readonly T[], today: string): T[] {
  const month = today.slice(0, 7);
  return list.filter((p) => !isPlannedDone(p) || p.month >= month);
}

export function sortPlanned<T extends PlannedExpense>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => a.month.localeCompare(b.month) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/**
 * 予定出費ごとの「取り置き済み・足りない」。済みでないものだけ。
 * 同じ取り置きに複数の予定出費を結んだときは、月の古い順に残高を充てていく（同じ残高を二重に数えない）。
 */
export function plannedStatuses(planned: readonly PlannedExpense[], balances: ReadonlyMap<Id, number>): Map<Id, PlannedStatus> {
  const pool = new Map<Id, number>();
  const result = new Map<Id, PlannedStatus>();
  const open = sortPlanned(planned.filter((p) => p.deletedAt === null && !isPlannedDone(p)));
  for (const p of open) {
    let covered = 0;
    if (p.reserveId) {
      const left = pool.get(p.reserveId) ?? Math.max(0, balances.get(p.reserveId) ?? 0);
      covered = Math.min(left, p.amount);
      pool.set(p.reserveId, left - covered);
    }
    result.set(p.id, { covered, shortfall: p.amount - covered });
  }
  return result;
}

/** その月の1日が through 以前か（過ぎてしまった月も含む） */
export function plannedStartsBy(p: Pick<PlannedExpense, "month">, through: string): boolean {
  return `${p.month}-01` <= through;
}

/** 決まった出費に入れる額：済みでなく、月の1日が through 以前のものの「足りない額」の合計 */
export function plannedCommitted(planned: readonly PlannedExpense[], statuses: ReadonlyMap<Id, PlannedStatus>, through: string): number {
  let sum = 0;
  for (const p of planned) {
    if (p.deletedAt !== null || isPlannedDone(p) || !plannedStartsBy(p, through)) continue;
    sum += statuses.get(p.id)?.shortfall ?? p.amount;
  }
  return sum;
}

/** もう予定出費の支払いに使った明細（済みにした明細と、「残り◯円にする」で引いた明細）。1つの支払いで2つの予定を減らさないために見る（v4.9.0） */
export function settledTxIds(planned: readonly PlannedExpense[]): Set<Id> {
  const used = new Set<Id>();
  for (const p of planned) {
    if (p.deletedAt !== null) continue;
    if (p.doneTxId) used.add(p.doneTxId);
    for (const part of p.partials ?? []) used.add(part.txId);
  }
  return used;
}

/** 予定出費の支払いにできる明細か：消していない支出で、どの予定にもまだ使っていないもの（収入・振替は予定を減らさない） */
export function canSettle(tx: Pick<Transaction, "id" | "type" | "deletedAt">, planned: readonly PlannedExpense[]): boolean {
  return tx.type === "expense" && tx.deletedAt === null && !settledTxIds(planned).has(tx.id);
}

/** 済みにするときの候補：その月の支出。結んだ取り置きで払ったものを先頭に、あとは日付の順。ほかの予定出費で使い済みのものは除く */
export function doneCandidates(p: PlannedExpense, txs: readonly Transaction[], planned: readonly PlannedExpense[]): Transaction[] {
  const used = settledTxIds(planned);
  const list = txs.filter((t) => t.deletedAt === null && t.type === "expense" && t.date.slice(0, 7) === p.month && !used.has(t.id));
  const rank = (t: Transaction) => (p.reserveId && t.reserveId === p.reserveId ? 0 : 1);
  return list.sort((a, b) => rank(a) - rank(b) || a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** 済みにする（txId が null なら明細なしで済み） */
export function markPlannedDone(p: PlannedExpense, txId: Id | null, now: string): PlannedExpense {
  const next: PlannedExpense = { ...p, doneAt: now };
  if (txId) next.doneTxId = txId;
  else delete next.doneTxId;
  return next;
}

/** 済みを取り消す */
export function reopenPlanned(p: PlannedExpense): PlannedExpense {
  const next: PlannedExpense = { ...p };
  delete next.doneAt;
  delete next.doneTxId;
  return next;
}

// ---- 予定出費から取り置きを作る ----

/** 予定出費に結んである、いま使える取り置き（削除していない・閉じていない）。なければ undefined */
export function linkedOpenReserve(p: Pick<PlannedExpense, "reserveId">, reserves: readonly Reserve[]): Reserve | undefined {
  if (!p.reserveId) return undefined;
  return reserves.find((r) => r.id === p.reserveId && r.deletedAt === null && !r.closedAt);
}

/**
 * 予定出費から作る取り置きの名前：予定の名前。同じ名前の取り置きがすでにあれば「（使う月）」を、
 * それでも重なれば「（使う月）2」…を付ける（取り置きの名前は重ならない決まり）。
 */
export function reserveNameForPlanned(p: Pick<PlannedExpense, "name" | "month">, reserves: readonly Reserve[]): string {
  const taken = new Set(reserves.filter((r) => r.deletedAt === null).map((r) => r.name.trim()));
  const base = p.name.trim();
  if (!taken.has(base)) return base;
  const withMonth = `${base}（${p.month}）`;
  if (!taken.has(withMonth)) return withMonth;
  for (let n = 2; ; n++) {
    const candidate = `${withMonth}${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** 取り置きごとの「予定：帰省 2027-01」（結んでいる、済みでない予定出費。月の順。複数は「、」でつなぐ） */
export function plannedNotesByReserve(planned: readonly PlannedExpense[]): Map<Id, string> {
  const names = new Map<Id, string[]>();
  for (const p of sortPlanned(planned.filter((x) => x.deletedAt === null && !isPlannedDone(x) && x.reserveId))) {
    const list = names.get(p.reserveId as Id) ?? [];
    list.push(`${p.name} ${p.month}`);
    names.set(p.reserveId as Id, list);
  }
  return new Map([...names].map(([id, list]) => [id, `予定：${list.join("、")}`]));
}

export type SetAsidePlan =
  /** 結んだ取り置きがある：その取り置きの「入れる」を開くだけ */
  | { kind: "existing"; reserve: Reserve }
  /** 結んだものがない：貯金として、名前＝予定の名前・目標額＝予定の金額・使う月＝予定の月で作って結ぶ（そのあと「入れる」を開く） */
  | { kind: "create"; reserve: Reserve; planned: PlannedExpense };

/** 「この予定のために取っておく」の計画 */
export function planSetAside(p: PlannedExpense, reserves: readonly Reserve[], base: Base): SetAsidePlan {
  const linked = linkedOpenReserve(p, reserves);
  if (linked) return { kind: "existing", reserve: linked };
  const reserve: Reserve = { ...base, name: reserveNameForPlanned(p, reserves), repeat: true, purpose: "save", targetAmount: p.amount, targetMonth: p.month };
  return { kind: "create", reserve, planned: { ...p, reserveId: reserve.id } };
}

// ---- 予定収入（予定出費の逆。改善2） ----
// 賞与など、入る月は分かるが額が決まっていない収入。見通しにだけ入り、使える額・週と月の予算・決まった出費には入れない。

export function isIncomeDone(p: Pick<PlannedIncome, "doneAt">): boolean {
  return p.doneAt !== undefined;
}

export interface PlannedIncomeDraft {
  name: string;
  month: string;
  amount: number | null;
}

/** 保存前のチェック。エラーの文章（なければ null） */
export function validatePlannedIncomeDraft(d: PlannedIncomeDraft): string | null {
  if (d.name.trim() === "") return "名前を入れてください";
  if (!isMonthKey(d.month)) return "月を 2027-06 の形で入れてください";
  if (d.amount === null || !isYen(d.amount) || d.amount <= 0) return "金額を1円以上で入れてください";
  return null;
}

/** 一覧の並び：月の順、同じ月は作った順 */
export function sortPlannedIncomes<T extends PlannedIncome>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => a.month.localeCompare(b.month) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** 見通しに入れる予定収入：削除・済みでないもの（月の順） */
export function openPlannedIncomes(list: readonly PlannedIncome[]): PlannedIncome[] {
  return sortPlannedIncomes(list.filter((p) => p.deletedAt === null && !isIncomeDone(p)));
}

/** 「入った」にするときの候補：その月の収入。ほかの予定収入で使い済みのものは除く。日付の順 */
export function incomeDoneCandidates(p: PlannedIncome, txs: readonly Transaction[], all: readonly PlannedIncome[]): Transaction[] {
  const used = new Set(all.filter((x) => x.deletedAt === null && x.id !== p.id && x.doneTxId).map((x) => x.doneTxId as Id));
  return txs
    .filter((t) => t.deletedAt === null && t.type === "income" && t.date.slice(0, 7) === p.month && !used.has(t.id))
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** 「入った」にする（txId が null なら明細なしで済み） */
export function markIncomeDone(p: PlannedIncome, txId: Id | null, now: string): PlannedIncome {
  const next: PlannedIncome = { ...p, doneAt: now };
  if (txId) next.doneTxId = txId;
  else delete next.doneTxId;
  return next;
}

/** 「入った」を取り消す */
export function reopenIncome(p: PlannedIncome): PlannedIncome {
  const next: PlannedIncome = { ...p };
  delete next.doneAt;
  delete next.doneTxId;
  return next;
}

// ---- 予定出費の繰り返し・見送り（v1.7.0） ----
// 繰り返し＝受け身（日が来たら勝手に起きる）、予定出費＝能動（いつ払うかは自分で決める）。
// 予定出費の繰り返しは「払ったら次の1件を作る」。月の単位だけ（◯か月ごと／毎年＝12か月ごと）。

/** 繰り返しの間隔（月）として使える値か（1〜120。画面は1〜36） */
export function isRepeatMonths(n: unknown): n is number {
  return Number.isSafeInteger(n) && (n as number) >= 1 && (n as number) <= 120;
}

/** 画面に出す繰り返し：「毎年」「6か月ごと」（なければ空） */
export function repeatText(p: Pick<PlannedExpense, "repeatMonths">): string {
  if (!p.repeatMonths) return "";
  return p.repeatMonths === 12 ? "毎年" : `${p.repeatMonths}か月ごと`;
}

/** 次の分の月：基準の月（払った月・ずらした月）から数える */
export function nextPlannedMonth(baseMonth: string, repeatMonths: number): string {
  return addMonths(baseMonth, repeatMonths);
}

/**
 * 払ったとき（明細を入れた・明細を選んだ・明細なし）：予定出費を支払いにして、繰り返しがあれば次の1件を作る。
 * 次の月は、払った月（明細があればその日付の月。明細なしは予定の月）から数える。ずらして別の月に払っても、払った月から数え直す。
 * 次の分は名前・金額・繰り返しを引き継ぐ。取り置きは、まだ使える（閉じていない）ときだけ引き継ぐ。
 */
export function completePlanned(
  p: PlannedExpense,
  tx: Pick<Transaction, "id" | "date"> | null,
  now: string,
  base: Base,
  reserveStillOpen: boolean,
): { done: PlannedExpense; next?: PlannedExpense } {
  const done = markPlannedDone(p, tx ? tx.id : null, now);
  if (!p.repeatMonths) return { done };
  const paidMonth = tx ? tx.date.slice(0, 7) : p.month;
  const next: PlannedExpense = { ...base, name: p.name, month: nextPlannedMonth(paidMonth, p.repeatMonths), amount: p.amount, repeatMonths: p.repeatMonths };
  if (p.reserveId && reserveStillOpen) next.reserveId = p.reserveId;
  done.nextId = next.id;
  return { done, next };
}

/** 支払いを取り消す：支払いを戻し、作っていた次の分が手つかず（支払いにしていない・削除していない）なら、いっしょに削除する */
export function reopenWithNext(p: PlannedExpense, all: readonly PlannedExpense[], now: string): PlannedExpense[] {
  const reopened = reopenPlanned(p);
  delete reopened.nextId;
  const out = [reopened];
  const next = p.nextId ? all.find((x) => x.id === p.nextId) : undefined;
  if (next && next.deletedAt === null && !isPlannedDone(next)) out.push({ ...next, deletedAt: now, updatedAt: now });
  return out;
}

// ---- 予定出費の一部を払ったとき（v4.9.0） ----

/** その目的に結んだ、済んでいない予定（月の順） */
export function linkedOpenPlanned(reserveId: Id, planned: readonly PlannedExpense[]): PlannedExpense[] {
  return sortPlanned(planned.filter((p) => p.deletedAt === null && !isPlannedDone(p) && p.reserveId === reserveId));
}

/**
 * 明細を保存したあと、予定出費をどうするか：
 *  ・done＝聞かずに済みにする（予定から開いて、全額以上を払った）／ask＝候補を出して聞く／null＝予定は関係ない
 *  ・収入・振替と、もう予定に使った明細は null。予定から開いた入力で種類を変えたときも、予定は変えない
 */
export function plannedAfterPayment(
  tx: Transaction,
  planned: readonly PlannedExpense[],
  /** plannedId＝「支払い（明細を入力）」で開いた予定。prevReserveId＝直す前の支払い元 */
  from: { plannedId?: Id; prevReserveId?: Id | null },
): { kind: "done"; planned: PlannedExpense } | { kind: "ask"; candidates: PlannedExpense[] } | null {
  if (!canSettle(tx, planned)) return null;
  if (from.plannedId) {
    const own = planned.find((p) => p.id === from.plannedId && p.deletedAt === null && !isPlannedDone(p));
    if (!own) return null;
    return tx.amount >= own.amount ? { kind: "done", planned: own } : { kind: "ask", candidates: [own] };
  }
  if (!tx.reserveId || tx.reserveId === from.prevReserveId) return null;
  const candidates = linkedOpenPlanned(tx.reserveId, planned);
  return candidates.length > 0 ? { kind: "ask", candidates } : null;
}

/** 「残り◯円にする」の残り。今回の支払い額で決める。全額以上・繰り返しのある予定（次回の金額が変わるため）では null */
export function plannedRemaining(p: PlannedExpense, paid: number): number | null {
  return !p.repeatMonths && paid > 0 && paid < p.amount ? p.amount - paid : null;
}

/** 残りの額にする。支払いにできない明細（canSettle）・済みの予定では変えない（そのときは null）。planned＝予定出費の全部 */
export function applyPartial(p: PlannedExpense, tx: Transaction, planned: readonly PlannedExpense[]): PlannedExpense | null {
  const remaining = plannedRemaining(p, tx.amount);
  if (remaining === null || p.deletedAt !== null || isPlannedDone(p) || !canSettle(tx, planned)) return null;
  return { ...p, amount: remaining, partials: [...(p.partials ?? []), { txId: tx.id, amount: tx.amount }] };
}

/** 引いた支払いが、あとで直された・消されたか（残りは自動では変えないので、予定を確かめてもらう） */
export function partialsChanged(p: PlannedExpense, txById: ReadonlyMap<Id, Transaction>): boolean {
  if (isPlannedDone(p)) return false;
  return (p.partials ?? []).some((x) => {
    const t = txById.get(x.txId);
    return !t || t.deletedAt !== null || t.type !== "expense" || t.amount !== x.amount;
  });
}

/** 予定を直して保存したとき：引いた支払いの控えを今の明細に合わせる（確かめ済みにする）。無くなった支払いは外す */
export function refreshPartials(p: PlannedExpense, txById: ReadonlyMap<Id, Transaction>): PlannedExpense {
  if (!p.partials) return p;
  const partials: PlannedPartial[] = [];
  for (const x of p.partials) {
    const t = txById.get(x.txId);
    if (t && t.deletedAt === null && t.type === "expense") partials.push({ txId: x.txId, amount: t.amount });
  }
  const next = { ...p, partials };
  if (partials.length === 0) delete (next as PlannedExpense).partials;
  return next;
}

/** 見送り：明細は作らず、次の分へ進む（月を繰り返しの間隔だけ進める）。取り置きの結びはそのまま。繰り返しがなければ null */
export function skipPlanned(p: PlannedExpense, now: string): PlannedExpense | null {
  if (!p.repeatMonths || isPlannedDone(p)) return null;
  return { ...p, month: nextPlannedMonth(p.month, p.repeatMonths), updatedAt: now };
}

/**
 * 見通しに出す先の分（見込み）：払っていない繰り返しの予定出費の、次以降の月。
 * 今の月（と、その予定の月）より先の月だけ、last の月まで。実際に払うと次の1件ができるので、先の分はここだけの見込み。
 */
export function futureOccurrences(list: readonly PlannedExpense[], todayMonth: string, lastMonth: string): PlannedExpense[] {
  const out: PlannedExpense[] = [];
  for (const p of list) {
    if (p.deletedAt !== null || isPlannedDone(p) || !p.repeatMonths) continue;
    const floor = p.month > todayMonth ? p.month : todayMonth;
    for (let k = 1; k <= 240; k++) {
      const month = addMonths(p.month, p.repeatMonths * k);
      if (month > lastMonth) break;
      if (month <= floor) continue;
      out.push({ ...p, id: `${p.id}:next${k}`, month, reserveId: undefined, nextId: undefined });
    }
  }
  return out;
}

/**
 * 予定出費と取り置きの二重の候補（v3.8.0）。名前が同じ（前後の空白は無視）か、金額と月が同じなら「似ている」。
 * 予定出費を別々に作ったときに、同じ出費を二重に数えていないか気づけるようにする（作る前に一度だけ知らせる。止めない）。
 */
export function similarReservesForPlanned(draft: { name: string; amount: number; month: string }, reserves: readonly Reserve[]): Reserve[] {
  const name = draft.name.trim();
  return reserves.filter((r) => r.deletedAt === null && !r.closedAt && r.yutori === undefined
    && ((name !== "" && r.name.trim() === name) || (r.targetAmount === draft.amount && r.targetMonth === draft.month)));
}

/** 取り置きを作るときの、似た予定出費（済んでいないもの）。v3.8.0 */
export function similarPlannedForReserve(draft: { name: string; targetAmount?: number; targetMonth?: string }, planned: readonly PlannedExpense[]): PlannedExpense[] {
  const name = draft.name.trim();
  return planned.filter((p) => p.deletedAt === null && p.doneAt === undefined
    && ((name !== "" && p.name.trim() === name) || (draft.targetAmount !== undefined && draft.targetMonth !== undefined && p.amount === draft.targetAmount && p.month === draft.targetMonth)));
}
