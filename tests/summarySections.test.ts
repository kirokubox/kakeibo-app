import assert from "node:assert/strict";
import test from "node:test";
import { defaultSettings } from "../src/constants.js";
import { hiddenSummarySections, isSummarySectionVisible, moveSummarySection, summarySectionOrder, SUMMARY_SECTIONS } from "../src/summarySections.js";

test("古い設定は通常表示ですべて出す", () => {
  const settings = defaultSettings();
  assert.deepEqual(hiddenSummarySections(settings), []);
  assert.ok(SUMMARY_SECTIONS.every(([key]) => isSummarySectionVisible(settings, key)));
});

test("保存した順番の未知・不足・重複を補う", () => {
  const defaults = SUMMARY_SECTIONS.map(([key]) => key);
  assert.deepEqual(summarySectionOrder(), defaults);
  assert.deepEqual(summarySectionOrder(["asset", "unknown", "asset", "tag"]), ["asset", "moneyType", "tag", ...defaults.filter((key) => !["asset", "tag", "moneyType"].includes(key))]);
  assert.deepEqual(moveSummarySection(defaults, "asset", "category").slice(0, 3), ["asset", "category", "destination"]);
});

test("かんたん表示の未選択時は3項目だけ出す", () => {
  const settings = { ...defaultSettings(), simpleMode: true };
  assert.deepEqual(SUMMARY_SECTIONS.filter(([key]) => isSummarySectionVisible(settings, key)).map(([key]) => key), ["category", "income", "asset"]);
});

test("本人の選択は表示モードを変えても優先する", () => {
  const settings = { ...defaultSettings(), simpleMode: true, hiddenSummarySections: ["tag"] };
  assert.equal(isSummarySectionVisible(settings, "tag"), false);
  assert.equal(isSummarySectionVisible(settings, "budget"), true);
});

test("分割前にタグを隠した設定は両方隠し、分割後の設定は個別に扱う", () => {
  const old = { ...defaultSettings(), hiddenSummarySections: ["tag"] };
  assert.equal(isSummarySectionVisible(old, "moneyType"), false);
  assert.equal(isSummarySectionVisible({ ...old, summaryTagSplit: true }, "moneyType"), true);
});
