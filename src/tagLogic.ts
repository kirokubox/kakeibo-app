// 自分で作るタグ（v3.0.0）。決めた理由は 05_開発・Webアプリ/60_改善の回/2026-12-06_使ってみての声の修正と壁打ち/00_壁打ちメモ.md §10・§11。
// - 1つの明細に複数付けられる。付けられるのは支出だけ（固定費の分類も）。収入・振替・残高修正には付けない。
// - 初めから「満足」「見直し」（固定のid）。名前を変える・消すのも自由。消したタグは論理削除（明細の印は残るが、出さない・数えない）。
// - 古い明細の tag（satisfied / regret）は、読むときに初めの2つへ読み替える（データは書き換えない）。daily（古い日常）はタグなし。
import type { Base, Id, TagDef, Transaction, TxType } from "./types.js";
import { TEXT_MAX } from "./textLimits.js";

export const SATISFIED_TAG_ID = "tag:satisfied";
export const REGRET_TAG_ID = "tag:regret";

/** グラフでタグを見分ける色（作った順に回す）。明細・チップは色を付けない（25「色を増やさない」） */
export const TAG_COLORS = ["#5a5fb0", "#c2570c", "#2f8f6b", "#b0417a", "#3d7fb8", "#8a6d1f", "#6b4fa0", "#4f7d2a"] as const;
/** タグなしの色（グラフ） */
export const NO_TAG_COLOR = "#9fb7ad";

export const TAG_NAME_MAX = TEXT_MAX.short;

/** 初めのタグ（満足・見直し）。分類の初期値と同じく、端末をまたいで同じid */
export function buildInitialTags(now: string): TagDef[] {
  const base = (id: Id): Base => ({ id, createdAt: now, updatedAt: now, deletedAt: null });
  return [
    { ...base(SATISFIED_TAG_ID), name: "満足", order: 0, colorIndex: 0 },
    { ...base(REGRET_TAG_ID), name: "見直し", order: 1, colorIndex: 1 },
  ];
}

/** 明細に付いているタグのid（古い tag の読み替えを含む）。消したタグも含む（表示で落とす） */
export function txTagIds(t: Pick<Transaction, "tag" | "tagIds">): Id[] {
  if (t.tagIds && t.tagIds.length > 0) return t.tagIds;
  if (t.tag === "satisfied") return [SATISFIED_TAG_ID];
  if (t.tag === "regret") return [REGRET_TAG_ID];
  return [];
}

/** 使えるタグ（消していない）を並び順に */
export function activeTags(tags: readonly TagDef[]): TagDef[] {
  return tags.filter((t) => t.deletedAt === null).sort((a, b) => a.order - b.order || a.createdAt.localeCompare(b.createdAt));
}

/** 明細に付いている、使えるタグ（並び順） */
export function tagsOfTx(t: Pick<Transaction, "tag" | "tagIds">, active: readonly TagDef[]): TagDef[] {
  const ids = new Set(txTagIds(t));
  return active.filter((d) => ids.has(d.id));
}

/** タグを付けられる明細か（支出だけ。v3.0.0：固定費の分類にも付けられる） */
export function canTag(type: TxType): boolean {
  return type === "expense";
}

export function tagColor(d: Pick<TagDef, "colorIndex">): string {
  return TAG_COLORS[((d.colorIndex % TAG_COLORS.length) + TAG_COLORS.length) % TAG_COLORS.length];
}

/** 新しいタグの名前の確かめ。問題があれば理由、無ければ null（同じ名前は使えない。消したタグの名前は使える） */
export function tagNameProblem(name: string, tags: readonly TagDef[], selfId?: Id): string | null {
  const n = name.trim();
  if (n === "") return "名前を入れてください";
  if (n.length > TAG_NAME_MAX) return `名前は${TAG_NAME_MAX}文字までです`;
  if (activeTags(tags).some((t) => t.id !== selfId && t.name === n)) return "同じ名前のタグがあります";
  return null;
}

/** 新しいタグ（並びは最後、色は今までで一番大きい番号の次） */
export function newTagDef(name: string, tags: readonly TagDef[], base: Base): TagDef {
  const order = tags.reduce((m, t) => Math.max(m, t.order), -1) + 1;
  const colorIndex = tags.reduce((m, t) => Math.max(m, t.colorIndex), -1) + 1;
  return { ...base, name: name.trim(), order, colorIndex };
}

/** 保存する形：タグを付けた明細は tagIds に移し、古い tag は消す。付けられない種類・空なら両方消す */
export function applyTagIds<T extends { tag?: Transaction["tag"]; tagIds?: Id[] }>(t: T, type: TxType, ids: readonly Id[]): T {
  const next = { ...t };
  delete next.tag;
  const uniq = [...new Set(ids)];
  if (canTag(type) && uniq.length > 0) next.tagIds = uniq;
  else delete next.tagIds;
  return next;
}

/** 元のタグを使う現役の支出だけを更新する。付け替え先が既にあれば1つにする。 */
export function retagExpenses(transactions: readonly Transaction[], sourceId: Id, targetId?: Id): Transaction[] {
  return transactions.flatMap((tx) => {
    if (tx.deletedAt !== null || !canTag(tx.type)) return [];
    const ids = txTagIds(tx);
    if (!ids.includes(sourceId)) return [];
    return [applyTagIds(tx, tx.type, ids.flatMap((id) => id !== sourceId ? [id] : targetId ? [targetId] : []))];
  });
}
