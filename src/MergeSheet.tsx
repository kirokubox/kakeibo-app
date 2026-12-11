import { useEffect, useState } from "react";
import { BottomSheet, ConfirmSheet } from "./BottomSheet";
import { isDuplicateAccountName, nextAccountOrder } from "./accountLogic";
import { mergeAccount, mergeCategory, mergeCountText } from "./mergeLogic";
import { getAllData, newBase, saveStores } from "./storage";
import type { Account, Category, DataSet } from "./types";
import { TEXT_MAX } from "./textLimits";

type Props = {
  source: Account | Category;
  kind: "account" | "category";
  initialTargetId?: string;
  onDone: (message: string) => void;
  onClose: () => void;
};

export function MergeSheet({ source, kind, initialTargetId, onDone, onClose }: Props) {
  const [data, setData] = useState<DataSet | null>(null);
  const [targetId, setTargetId] = useState(initialTargetId ?? "");
  const [newName, setNewName] = useState("");
  const [confirm, setConfirm] = useState(Boolean(initialTargetId));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { void getAllData().then(setData).catch((e) => setError(e instanceof Error ? e.message : "読み込めませんでした")); }, []);
  const account = kind === "account" ? source as Account : null;
  const category = kind === "category" ? source as Category : null;
  const choices = account
    ? (data?.accounts ?? []).filter((a) => a.deletedAt === null && a.id !== account.id && a.group === account.group).sort((a, b) => a.order - b.order)
    : (data?.categories ?? []).filter((c) => c.deletedAt === null && c.id !== category?.id && c.parentId !== null && c.kind === category?.kind)
      .sort((a, b) => (data?.categories.find((p) => p.id === a.parentId)?.order ?? 0) - (data?.categories.find((p) => p.id === b.parentId)?.order ?? 0) || a.order - b.order);
  const creating = account !== null && targetId === "new";
  const target = choices.find((c) => c.id === targetId);
  const ready = !!target || (creating && newName.trim() !== "" && !isDuplicateAccountName(data?.accounts ?? [], newName));
  const preview = data && ready ? (() => {
    try {
      if (category) return mergeCategory(data, category.id, targetId, new Date().toISOString());
      const destination: Account = creating ? { ...newBase(), name: newName.trim(), group: account!.group, order: nextAccountOrder(data.accounts, account!.group), includeInUsable: account!.includeInUsable, hidden: false, openingBalance: 0, ...(account!.card ? { card: { ...account!.card } } : {}) } : target as Account;
      return mergeAccount(data, account!.id, destination, new Date().toISOString());
    } catch { return null; }
  })() : null;
  const run = async () => {
    setBusy(true);
    try {
      const fresh = await getAllData();
      const at = new Date().toISOString();
      const plan = category ? mergeCategory(fresh, category.id, targetId, at) : mergeAccount(fresh, account!.id,
        creating ? { ...newBase(), name: newName.trim(), group: account!.group, order: nextAccountOrder(fresh.accounts, account!.group), includeInUsable: account!.includeInUsable, hidden: false, openingBalance: 0, ...(account!.card ? { card: { ...account!.card } } : {}) } : fresh.accounts.find((a) => a.id === targetId)!, at);
      await saveStores(plan.changes);
      onDone("まとめました");
    } catch (e) { setError(e instanceof Error ? e.message : "まとめられませんでした"); setBusy(false); setConfirm(false); }
  };
  if (confirm && preview) return <ConfirmSheet centered title="まとめますか" message={`${mergeCountText(preview.counts)}を「${creating ? newName.trim() : target?.name}」へ移して、「${source.name}」を削除します。元に戻せません。先にバックアップを書き出しておくと安心です。`} confirmLabel="まとめる" danger busy={busy} onConfirm={() => void run()} onClose={() => setConfirm(false)} />;
  return <BottomSheet title={account ? "ほかの資産にまとめる" : "ほかの分類にまとめる"} onClose={onClose} footer={<button type="button" className="primary-btn save-btn" disabled={!ready || busy} onClick={() => setConfirm(true)}>確認へ</button>}>
    <div className="filter-sheet">
      {error && <p className="notice danger" role="alert">{error}</p>}
      <p className="field-hint">移す先を選んでください。同じ種類だけ選べます。</p>
      <div className="radio-list" role="radiogroup" aria-label="まとめる先">
        {choices.map((c) => <button key={c.id} type="button" role="radio" aria-checked={targetId === c.id} className={`radio${targetId === c.id ? " on" : ""}`} onClick={() => setTargetId(c.id)}>{category ? `${data?.categories.find((p) => p.id === (c as Category).parentId)?.name ?? ""} › ` : ""}{c.name}{c.hidden ? "（非表示）" : ""}</button>)}
        {account && <button type="button" role="radio" aria-checked={creating} className={`radio${creating ? " on" : ""}`} onClick={() => setTargetId("new")}>新しい資産を作ってまとめる</button>}
      </div>
      {creating && <div className="field"><label className="field-label" htmlFor="merge-name">新しい資産の名前</label><input id="merge-name" className="text-input" value={newName} maxLength={TEXT_MAX.name} onChange={(e) => setNewName(e.target.value)} placeholder="例：昔の口座" /></div>}
    </div>
  </BottomSheet>;
}
