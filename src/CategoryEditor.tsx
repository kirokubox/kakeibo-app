import { useEffect, useState } from "react";
import { BottomSheet, ChoiceSheet, ConfirmSheet } from "./BottomSheet";
import {
  COST_TYPE_DESCRIPTIONS,
  COST_TYPE_LABELS,
  checkCategoryDelete,
  costTypeOf,
  defaultCostTypeForNew,
  isDuplicateCategoryName,
  moveToParent,
  nextCategoryOrder,
} from "./categoryLogic";
import type { DeleteCheck } from "./categoryLogic";
import { Icon } from "./Icon";
import { KebabMenu } from "./KebabMenu";
import { MergeSheet } from "./MergeSheet";
import { getAllData, newBase, saveRecord, softDelete } from "./storage";
import { YenInput } from "./YenInput";
import type { Category, CategoryKind, CostType, Id } from "./types";
import { TEXT_MAX } from "./textLimits";

const COST_TYPES: CostType[] = ["fixed", "variable"];

interface DeleteProps {
  onMerge?: () => void;
  category: Category;
  categories: Category[];
  onDone: (message: string) => void;
  onClose: () => void;
}

/** 削除の確認。使われている・小分類が残っているときは理由を出し、使われているなら非表示を案内する */
export function CategoryDeleteDialog({ category, categories, onDone, onClose, onMerge }: DeleteProps) {
  const [transactionCount, setTransactionCount] = useState(0);
  const [check, setCheck] = useState<DeleteCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");

  useEffect(() => {
    let cancelled = false;
    getAllData()
      .then((data) => {
        if (!cancelled) {
          setCheck(checkCategoryDelete(category, categories, data));
          setTransactionCount(data.transactions.filter((tx) => tx.deletedAt === null && tx.categoryId === category.id).length);
        }
      })
      .catch((e) => {
        if (!cancelled) setFailure(e instanceof Error ? e.message : "確認できませんでした");
      });
    return () => {
      cancelled = true;
    };
  }, [category, categories]);

  const act = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    try {
      await action();
      onDone(message);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "保存できませんでした");
      setBusy(false);
    }
  };

  if (failure) {
    return (
      <BottomSheet title="できませんでした" onClose={onClose}>
        <p className="sheet-message">{failure}</p>
        <div className="sheet-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>
            閉じる
          </button>
        </div>
      </BottomSheet>
    );
  }
  if (check === null) return null;
  if (check.ok) {
    return (
      <ConfirmSheet
        centered={onMerge !== undefined}
        title="この分類を削除しますか"
        message={`「${category.name}」を削除します。使っている明細はないので、一覧から消えます。`}
        confirmLabel="削除"
        danger
        busy={busy}
        onConfirm={() => void act(() => softDelete("categories", category.id), "削除しました")}
        onClose={onClose}
      />
    );
  }
  if (onMerge && check.suggestHide) {
    return (
      <BottomSheet centered title={transactionCount > 0 ? `${transactionCount}件の明細で使っています` : "ほかの設定で使っています"}
        onClose={() => { if (!busy) onClose(); }}>
        <div className="choice-list">
          <button type="button" className="choice" disabled={busy} onClick={onMerge}>ほかの分類にまとめる</button>
          <button type="button" className="choice" disabled={busy || category.hidden}
            onClick={() => void act(() => saveRecord("categories", { ...category, hidden: true }), "非表示にしました")}>非表示にする</button>
          <button type="button" className="choice" disabled={busy} onClick={onClose}>キャンセル</button>
        </div>
      </BottomSheet>
    );
  }
  return (
    <BottomSheet title="削除できません" onClose={onClose}>
      <p className="sheet-message">{check.reason}</p>
      <div className="sheet-actions">
        <button type="button" className="secondary-btn" onClick={onClose}>
          閉じる
        </button>
        {check.suggestHide && !category.hidden && (
          <button
            type="button"
            className="primary-btn"
            disabled={busy}
            onClick={() => void act(() => saveRecord("categories", { ...category, hidden: true }).then(() => undefined), "非表示にしました")}
          >
            非表示にする
          </button>
        )}
      </div>
    </BottomSheet>
  );
}

interface Props {
  /** 編集する小分類。新規は null */
  leaf: Category | null;
  kind: CategoryKind;
  /** 新規のときの大分類（編集のときは今の大分類） */
  parentId: Id;
  categories: Category[];
  onBack: () => void;
  onDone: (message: string) => void;
}

/** 小分類の追加・編集 */
export function CategoryEditor({ leaf, kind, parentId, categories, onBack, onDone }: Props) {
  const isNew = leaf === null;
  const [name, setName] = useState(leaf?.name ?? "");
  const [parent, setParent] = useState<Id>(leaf?.parentId ?? parentId);
  const [costType, setCostType] = useState<CostType>(leaf ? costTypeOf(leaf) : defaultCostTypeForNew());
  const [target, setTarget] = useState<number | null>(leaf?.monthlyTarget ?? null);
  const [hidden, setHidden] = useState(leaf?.hidden ?? false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<null | "parent" | "delete" | "merge" | "duplicate">(null);

  const [mergeTarget, setMergeTarget] = useState<Category | null>(null);
  const parents = categories.filter((c) => c.deletedAt === null && c.kind === kind && c.parentId === null && (!c.hidden || c.id === parent));
  const parentName = categories.find((c) => c.id === parent)?.name ?? "";

  /** 種類と目安（支出の小分類だけ）。tagMode は古いバックアップとの互換で、種類に合わせて残す（固定費＝none、変動費＝defaultDaily） */
  const costFields = (): Pick<Category, "tagMode" | "costType" | "monthlyTarget"> => {
    if (kind !== "expense") return { tagMode: "none", costType: undefined, monthlyTarget: undefined };
    return { tagMode: costType === "fixed" ? "none" : "defaultDaily", costType, monthlyTarget: target !== null && target > 0 ? target : undefined };
  };

  const handleSave = async () => {
    const trimmed = name.trim();
    if (trimmed === "") return setError("名前を入れてください");
    if (isDuplicateCategoryName(categories, trimmed, kind, parent, leaf?.id)) {
      if (!leaf) return setError("同じ大分類の中に同じ名前の小分類があります");
      const duplicate = categories.find((c) => c.deletedAt === null && c.id !== leaf.id
        && c.kind === kind && c.parentId === parent && c.name.trim() === trimmed);
      if (duplicate) {
        setMergeTarget(duplicate);
        setSheet("duplicate");
      }
      return;
    }
    setBusy(true);
    setError("");
    try {
      let record: Category;
      if (leaf) {
        const moved = moveToParent(categories, leaf.id, parent);
        if (!moved) throw new Error("大分類を移せませんでした");
        record = { ...moved, name: trimmed, hidden, ...costFields() };
      } else {
        record = {
          ...newBase(),
          kind,
          parentId: parent,
          name: trimmed,
          order: nextCategoryOrder(categories, kind, parent),
          hidden: false,
          ...costFields(),
        };
      }
      // 空の項目は持たない（古い版・バックアップの形のまま）
      if (record.costType === undefined) delete record.costType;
      if (record.monthlyTarget === undefined) delete record.monthlyTarget;
      await saveRecord("categories", record);
      onDone("保存しました");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存できませんでした");
      setBusy(false);
    }
  };

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={onBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">{isNew ? "小分類を追加" : "小分類を編集"}</h1>
        {!isNew && <KebabMenu items={[{ label: "ほかの分類にまとめる", onSelect: () => { setMergeTarget(null); setSheet("merge"); } }, { label: "削除", danger: true, onSelect: () => setSheet("delete") }]} />}
      </header>
      <main className="content">
        {error && (
          <p className="notice danger" role="alert">
            {error}
          </p>
        )}
        <section className="card form">
          <div className="field">
            <label className="field-label" htmlFor="cat-name">
              名前
            </label>
            <input id="cat-name" className="text-input" type="text" value={name} maxLength={TEXT_MAX.short} autoComplete="off" onChange={(e) => setName(e.target.value)} />
          </div>

          <div className="field">
            <span className="field-label">大分類</span>
            <button type="button" className="select-btn" onClick={() => setSheet("parent")}>
              <span>{parentName}</span>
              <Icon name="chevron-right" size={18} />
            </button>
            {!isNew && <p className="field-hint">移すと、移した先の末尾に並びます</p>}
          </div>

          {kind === "expense" && (
            <>
              <div className="field">
                <span className="field-label" id="cat-cost-label">
                  お金の種類
                </span>
                <div className="radio-list" role="radiogroup" aria-labelledby="cat-cost-label">
                  {COST_TYPES.map((m) => (
                    <button key={m} type="button" role="radio" aria-checked={m === costType} className={`radio${m === costType ? " on" : ""}`} onClick={() => setCostType(m)}>
                      <span className="choice-text">
                        <span className="choice-label">{COST_TYPE_LABELS[m]}</span>
                        <span className="choice-desc">{COST_TYPE_DESCRIPTIONS[m]}</span>
                      </span>
                      {m === costType && <Icon name="check" size={20} />}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="cat-target">
                  月の目安
                </label>
                <YenInput id="cat-target" value={target} onChange={setTarget} ariaLabel="月の目安" />
                <p className="field-hint">入れると、ホームに使った額と並べて出ます</p>
              </div>
            </>
          )}

          {!isNew && (
            <label className="toggle-row">
              <span>
                非表示にする
                <span className="field-hint block">入力の候補に出なくなります。過去の明細と集計には残ります</span>
              </span>
              <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
            </label>
          )}
        </section>
        <div className={`actions save-band${isNew ? "" : " split"}`}>
          {!isNew && <button type="button" className="secondary-btn danger-text" disabled={busy} onClick={() => setSheet("delete")}>削除</button>}
          <button type="button" className="primary-btn wide" disabled={busy} onClick={() => void handleSave()}>
            保存
          </button>
        </div>
      </main>

      {sheet === "parent" && (
        <ChoiceSheet title="大分類" options={parents.map((p) => ({ value: p.id, label: p.name }))} value={parent} onSelect={setParent} onClose={() => setSheet(null)} />
      )}
      {sheet === "delete" && leaf && (
        <CategoryDeleteDialog onMerge={() => { setMergeTarget(null); setSheet("merge"); }} category={leaf} categories={categories} onDone={onDone} onClose={() => setSheet(null)} />
      )}
      {sheet === "duplicate" && mergeTarget && <ConfirmSheet centered title={`「${mergeTarget.name}」はもうあります。まとめますか`}
        message="" confirmLabel="まとめる" danger onConfirm={() => setSheet("merge")} onClose={() => setSheet(null)} />}
      {sheet === "merge" && leaf && <MergeSheet initialTargetId={mergeTarget?.id} source={leaf} kind="category" onDone={onDone} onClose={() => setSheet(null)} />}
    </>
  );
}
