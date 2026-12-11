// v3.0.0：自分で作るタグ（壁打ちメモ 2026-12-06 §10・§11）
import assert from "node:assert/strict";
import test from "node:test";
import { buildBackup, validateBackup } from "../src/backup.js";
import { DATA_STORE_NAMES } from "../src/types.js";
import type { TagDef } from "../src/types.js";
import { DB_VERSION, defaultSettings } from "../src/constants.js";
import { planUpgrade } from "../src/dbMigration.js";
import { buildSearchIndex, emptyFilter, filterChips, removeFilter, searchTransactions } from "../src/searchLogic.js";
import { focusLabel, tagMonthTrend, tagSpendBreakdown } from "../src/summaryLogic.js";
import {
  REGRET_TAG_ID,
  SATISFIED_TAG_ID,
  activeTags,
  applyTagIds,
  buildInitialTags,
  canTag,
  newTagDef,
  retagExpenses,
  tagColor,
  TAG_COLORS,
  tagNameProblem,
  tagsOfTx,
  txTagIds,
} from "../src/tagLogic.js";
import { T0, T1, emptyData, sampleData, tx } from "./fixtures.js";

const OCT = { start: "2026-10-01", end: "2026-10-31" };
const NO_FIXED = new Set<string>();
function tag(id: string, name: string, order: number, extra: Partial<TagDef> = {}): TagDef {
  return { id, createdAt: T0, updatedAt: T0, deletedAt: null, name, order, colorIndex: order, ...extra };
}
const TAGS = [...buildInitialTags(T0), tag("tg1", "旅行", 2), tag("tg2", "消した", 3, { deletedAt: T1 })];

test("初めのタグは満足・見直し（固定のid・並び順）", () => {
  const init = buildInitialTags(T0);
  assert.deepEqual(init.map((t) => [t.id, t.name, t.order]), [[SATISFIED_TAG_ID, "満足", 0], [REGRET_TAG_ID, "見直し", 1]]);
});

test("古い tag の読み替え：satisfied→満足、regret→見直し、daily・無し→タグなし。tagIds があればそちら", () => {
  assert.deepEqual(txTagIds({ tag: "satisfied" }), [SATISFIED_TAG_ID]);
  assert.deepEqual(txTagIds({ tag: "regret" }), [REGRET_TAG_ID]);
  assert.deepEqual(txTagIds({ tag: "daily" }), []);
  assert.deepEqual(txTagIds({}), []);
  assert.deepEqual(txTagIds({ tag: "regret", tagIds: ["tg1"] }), ["tg1"]);
});

test("使えるタグ・明細のタグ：消したタグは出さない。並びは order", () => {
  assert.deepEqual(activeTags(TAGS).map((t) => t.name), ["満足", "見直し", "旅行"]);
  assert.deepEqual(tagsOfTx({ tagIds: ["tg1", "tg2", SATISFIED_TAG_ID] }, activeTags(TAGS)).map((t) => t.name), ["満足", "旅行"]);
});

test("タグを付けられるのは支出だけ（収入・振替・残高修正は付けない）", () => {
  assert.equal(canTag("expense"), true);
  for (const t of ["income", "transfer", "adjustment"] as const) assert.equal(canTag(t), false);
  const saved = applyTagIds({ tag: "regret" as const, tagIds: ["x"] }, "income", ["tg1"]);
  assert.equal("tag" in saved, false);
  assert.equal("tagIds" in saved, false);
  assert.deepEqual(applyTagIds<{ tag?: "regret"; tagIds?: string[] }>({ tag: "regret" }, "expense", ["tg1", "tg1"]).tagIds, ["tg1"]);
});

test("タグの名前：空・21文字以上・同じ名前は不可。消したタグの名前と、自分の今の名前は使える", () => {
  assert.equal(tagNameProblem("  ", TAGS), "名前を入れてください");
  assert.equal(tagNameProblem("あ".repeat(21), TAGS), "名前は20文字までです");
  assert.equal(tagNameProblem("あ".repeat(20), TAGS), null);
  assert.equal(tagNameProblem(" 旅行 ", TAGS), "同じ名前のタグがあります");
  assert.equal(tagNameProblem("消した", TAGS), null);
  assert.equal(tagNameProblem("旅行", TAGS, "tg1"), null);
});

test("新しいタグ：並びは最後、色は今までで一番大きい番号の次（消したタグも数える）。色は8色を回す", () => {
  const t = newTagDef(" 仕事 ", TAGS, { id: "n1", createdAt: T1, updatedAt: T1, deletedAt: null });
  assert.equal(t.name, "仕事");
  assert.equal(t.order, 4);
  assert.equal(t.colorIndex, 4);
  assert.equal(tagColor({ colorIndex: 8 }), TAG_COLORS[0]);
});

test("DB v4：tags のストアを足す。前の版から上げるときも作る", () => {
  assert.equal(DB_VERSION, 4);
  assert.ok(DATA_STORE_NAMES.includes("tags"));
  const plan = planUpgrade([...DATA_STORE_NAMES.filter((n) => n !== "tags"), "settings"]);
  assert.deepEqual(plan.create, ["tags"]);
});

test("バックアップ：タグを書き出して読み戻せる。tags の無い古いバックアップも読める（空のまま）", () => {
  const data = { ...sampleData(), tags: TAGS };
  data.transactions = [tx("m1", { tagIds: ["tg1", SATISFIED_TAG_ID] })];
  const file = buildBackup(data, defaultSettings(), T1);
  const r = validateBackup(JSON.parse(JSON.stringify(file)));
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.deepEqual(r.backup.tags.map((t) => t.name), ["満足", "見直し", "旅行", "消した"]);
    assert.deepEqual(r.backup.transactions[0].tagIds, ["tg1", SATISFIED_TAG_ID]);
  }
  const old = JSON.parse(JSON.stringify(buildBackup(emptyData(), defaultSettings(), T1))) as Record<string, unknown>;
  delete old.tags;
  const r2 = validateBackup(old);
  assert.equal(r2.ok, true);
  if (r2.ok) assert.deepEqual(r2.backup.tags, []);
  const bad = JSON.parse(JSON.stringify(file)) as { transactions: Array<{ tagIds: unknown }> };
  bad.transactions[0].tagIds = "tg1";
  assert.equal(validateBackup(bad).ok, false);
});

test("集計：1つの明細に複数のタグ→それぞれに全額を数え、合計は100%をこえる。消したタグは数えずタグなし", () => {
  const txs = [
    tx("a", { amount: 1000, tagIds: [SATISFIED_TAG_ID, "tg1"] }),
    tx("b", { amount: 500, tagIds: ["tg2"] }), // 消したタグだけ→タグなし
    tx("c", { amount: 300, date: "2026-09-15", tagIds: ["tg1"] }),
  ];
  const b = tagSpendBreakdown(txs, OCT, NO_FIXED, TAGS);
  assert.equal(b.base, 1500);
  assert.equal(b.overlap, true);
  assert.deepEqual(b.rows.map((r) => [r.name, r.amount]), [["満足", 1000], ["旅行", 1000], ["タグなし", 500], ["見直し", 0]]);
  assert.ok(b.rows.reduce((s, r) => s + r.ratio, 0) > 1);
  const trend = tagMonthTrend(txs, "2026-10", NO_FIXED, "tg1", TAGS);
  assert.deepEqual(trend.slice(-2).map((m) => m.amount), [300, 1000]);
  assert.deepEqual(tagMonthTrend(txs, "2026-10", NO_FIXED, null, TAGS).slice(-1)[0].amount, 500);
  assert.equal(focusLabel({ kind: "tag", id: "tg1" }, TAGS), "旅行");
  assert.equal(focusLabel({ kind: "tag", id: null }, TAGS), "タグなし");
  assert.equal(focusLabel({ kind: "money", key: "fixed" }, TAGS), "固定費");
});

test("検索：選んだどれかのタグが付いた支出。タグなしは使えるタグが1つも無い支出（収入は入らない）", () => {
  const txs = [
    tx("a", { amount: 1, tagIds: [SATISFIED_TAG_ID, "tg1"] }),
    tx("b", { amount: 2, tag: "regret" }),
    tx("c", { amount: 3, tagIds: ["tg2"] }),
    tx("d", { amount: 4 }),
    tx("e", { type: "income", amount: 5 }),
  ];
  const index = buildSearchIndex(txs);
  const active = new Set(activeTags(TAGS).map((t) => t.id));
  const ids = (tags: string[]) => searchTransactions(index, { ...emptyFilter(), tags }, [], "2026-10-25", active).map((t) => t.id).sort();
  assert.deepEqual(ids(["tg1"]), ["a"]);
  assert.deepEqual(ids([REGRET_TAG_ID, "tg1"]), ["a", "b"]);
  assert.deepEqual(ids(["none"]), ["c", "d"]);
  const f = { ...emptyFilter(), tags: [SATISFIED_TAG_ID, "none", "tg2"] };
  assert.deepEqual(filterChips(f, [], [], "2026-10-25", TAGS).map((c) => c.label), ["満足", "タグなし", "消したタグ"]);
  assert.deepEqual(removeFilter(f, `tag:${SATISFIED_TAG_ID}`).tags, ["none", "tg2"]); // id の「:」でも外せる
});

test("v3.0.1：行の中の短い日付は 12/3(木)。今年以外は年を付ける（生の日付を出さない）", async () => {
  const { formatShortDate } = await import("../src/dateUtils.js");
  assert.equal(formatShortDate("2026-12-03", "2026-12-06"), "12/3(木)");
  assert.equal(formatShortDate("2025-12-03", "2026-12-06"), "2025/12/3(水)");
});

test("タグをまとめると重複せず、外すと旧形式のタグも消える", () => {
  const rows = [
    tx("legacy", { tag: "satisfied" }),
    tx("both", { tagIds: ["target", SATISFIED_TAG_ID, "other"] }),
    tx("deleted", { tagIds: [SATISFIED_TAG_ID], deletedAt: T1 }),
    tx("other", { tagIds: ["other"] }),
  ];
  const merged = retagExpenses(rows, SATISFIED_TAG_ID, "target");
  assert.deepEqual(merged.map((row) => [row.id, txTagIds(row)]), [
    ["legacy", ["target"]], ["both", ["target", "other"]],
  ]);
  assert.deepEqual(retagExpenses(rows, SATISFIED_TAG_ID).map(txTagIds), [[], ["target", "other"]]);
  assert.deepEqual(retagExpenses(merged, SATISFIED_TAG_ID, "target"), []);
});
