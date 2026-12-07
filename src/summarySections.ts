import type { Settings } from "./types.js";

export const SUMMARY_SECTIONS = [
  ["category", "支出の内訳"], ["destination", "収入の行き先"], ["moneyType", "お金の種類"], ["tag", "タグ"], ["budget", "予算と実績"],
  ["income", "月ごとの収入と支出"], ["payday", "給料日区切りの使える額"],
  ["asset", "資産の残高の推移"], ["adjust", "残高修正"], ["subscription", "サブスク見直し"],
] as const;

/** 古い設定や将来の項目追加にも対応する表示順。未知と重複を除き、不足分は既定の順で補う。 */
export function summarySectionOrder(saved?: readonly string[]): string[] {
  const defaults = SUMMARY_SECTIONS.map(([key]) => key);
  const known = new Set<string>(defaults);
  const order = [...new Set((saved ?? []).filter((key) => known.has(key)))];
  if (order.includes("tag") && !order.includes("moneyType")) order.splice(order.indexOf("tag"), 0, "moneyType");
  return [...order, ...defaults.filter((key) => !order.includes(key))];
}

export function moveSummarySection(order: readonly string[], from: string, to: string): string[] {
  const next = summarySectionOrder(order);
  const source = next.indexOf(from);
  const target = next.indexOf(to);
  if (source < 0 || target < 0 || source === target) return next;
  next.splice(source, 1);
  next.splice(target, 0, from);
  return next;
}

const SIMPLE_VISIBLE = new Set(["category", "income", "asset"]);

export function hiddenSummarySections(settings: Settings): string[] {
  if (settings.hiddenSummarySections !== undefined) return !settings.summaryTagSplit && settings.hiddenSummarySections.includes("tag") && !settings.hiddenSummarySections.includes("moneyType")
    ? [...settings.hiddenSummarySections, "moneyType"] : settings.hiddenSummarySections;
  if (settings.simpleMode) return SUMMARY_SECTIONS.map(([key]) => key).filter((key) => !SIMPLE_VISIBLE.has(key));
  return settings.hideSummaryAdjustmentByDefault ? ["adjust"] : [];
}

export function isSummarySectionVisible(settings: Settings, key: string): boolean {
  return !hiddenSummarySections(settings).includes(key);
}
