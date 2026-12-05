import type { Account, Category, DataSet, DataStoreName, DataStoreRecords, Id } from "./types.js";

export type MergeCounts = Partial<Record<DataStoreName, number>>;
export interface MergePlan {
  changes: { [K in DataStoreName]?: DataStoreRecords[K][] };
  counts: MergeCounts;
}

/** 参照の付け替えと元の論理削除を、保存前にひとまとまりで作る。 */
export function mergeAccount(data: DataSet, sourceId: Id, target: Account, at: string): MergePlan {
  const source = data.accounts.find((a) => a.id === sourceId && a.deletedAt === null);
  if (!source || target.deletedAt !== null || source.id === target.id || source.group !== target.group) throw new Error("同じ種類の別の資産を選んでください");
  const counts: MergeCounts = {};
  const changes: MergePlan["changes"] = {};
  const collect = <K extends DataStoreName>(key: K, rows: DataStoreRecords[K][], map: (row: DataStoreRecords[K]) => DataStoreRecords[K] | null) => {
    const changed = rows.map(map).filter((r): r is DataStoreRecords[K] => r !== null);
    if (changed.length) { (changes as Record<string, unknown>)[key] = changed; counts[key] = changed.filter((r) => r.deletedAt === null).length; }
  };
  const replace = (id: Id) => id === sourceId ? target.id : id;
  collect("transactions", data.transactions, (t) => t.accountId === sourceId || t.toAccountId === sourceId ? { ...t, accountId: replace(t.accountId), toAccountId: t.toAccountId ? replace(t.toAccountId) : undefined } : null);
  collect("recurrings", data.recurrings, (r) => r.template.accountId === sourceId || r.template.toAccountId === sourceId ? { ...r, template: { ...r.template, accountId: replace(r.template.accountId), toAccountId: r.template.toAccountId ? replace(r.template.toAccountId) : undefined } } : null);
  collect("favorites", data.favorites, (f) => f.template.accountId === sourceId || f.template.toAccountId === sourceId ? { ...f, template: { ...f.template, accountId: replace(f.template.accountId), toAccountId: f.template.toAccountId ? replace(f.template.toAccountId) : undefined } } : null);
  collect("payrolls", data.payrolls, (p) => p.accountId === sourceId || p.lines.some((l) => l.kind === "settlement" && l.accountId === sourceId) ? { ...p, accountId: replace(p.accountId), lines: p.lines.map((l) => l.kind === "settlement" ? { ...l, accountId: replace(l.accountId) } : l) } : null);
  collect("plannedIncomes", data.plannedIncomes, (p) => p.accountId === sourceId ? { ...p, accountId: target.id } : null);
  collect("cardStatements", data.cardStatements, (s) => s.cardAccountId === sourceId ? { ...s, cardAccountId: target.id } : null);
  const otherAccounts = data.accounts.filter((a) => a.id !== sourceId && a.id !== target.id && a.card?.paymentAccountId === sourceId).map((a) => ({ ...a, card: { ...a.card!, paymentAccountId: target.id } }));
  const mergedTarget = { ...target, openingBalance: target.openingBalance + source.openingBalance, lastCheck: null, ...(target.card?.paymentAccountId === sourceId ? { card: { ...target.card, paymentAccountId: target.id } } : {}) };
  changes.accounts = [...otherAccounts, mergedTarget, { ...source, deletedAt: at }];
  counts.accounts = otherAccounts.filter((a) => a.deletedAt === null).length;
  return { changes, counts };
}

export function mergeCategory(data: DataSet, sourceId: Id, targetId: Id, at: string): MergePlan {
  const source = data.categories.find((c) => c.id === sourceId && c.deletedAt === null);
  const target = data.categories.find((c) => c.id === targetId && c.deletedAt === null);
  if (!source || !target || source.id === target.id || source.parentId === null || target.parentId === null || source.kind !== target.kind) throw new Error("同じ種類の別の小分類を選んでください");
  const counts: MergeCounts = {};
  const changes: MergePlan["changes"] = { categories: [{ ...source, deletedAt: at }] };
  const collect = <K extends DataStoreName>(key: K, rows: DataStoreRecords[K][], map: (row: DataStoreRecords[K]) => DataStoreRecords[K] | null) => {
    const changed = rows.map(map).filter((r): r is DataStoreRecords[K] => r !== null);
    if (changed.length) { (changes as Record<string, unknown>)[key] = changed; counts[key] = changed.filter((r) => r.deletedAt === null).length; }
  };
  collect("transactions", data.transactions, (t) => t.categoryId === sourceId ? { ...t, categoryId: targetId } : null);
  collect("recurrings", data.recurrings, (r) => r.template.categoryId === sourceId ? { ...r, template: { ...r.template, categoryId: targetId } } : null);
  collect("favorites", data.favorites, (f) => f.template.categoryId === sourceId ? { ...f, template: { ...f.template, categoryId: targetId } } : null);
  collect("payrolls", data.payrolls, (p) => p.lines.some((l) => l.kind !== "settlement" && l.categoryId === sourceId) ? { ...p, lines: p.lines.map((l) => l.kind !== "settlement" && l.categoryId === sourceId ? { ...l, categoryId: targetId } : l) } : null);
  return { changes, counts };
}

export function mergeCountText(counts: MergeCounts): string {
  const labels: Partial<Record<DataStoreName, string>> = { transactions: "明細", recurrings: "繰り返し", favorites: "よく使う入力", payrolls: "給料明細", accounts: "カード設定", plannedIncomes: "予定収入", cardStatements: "カード照合" };
  return Object.entries(counts).filter(([, n]) => n > 0).map(([key, n]) => `${labels[key as DataStoreName]}${n}件`).join("・") || "参照0件";
}
