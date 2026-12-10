import { useCallback, useEffect, useMemo, useState } from "react";
import { targetListGroups, withMonthlyTarget } from "./categoryLogic";
import { Icon } from "./Icon";
import { formatYen } from "./money";
import { getAll, saveRecord } from "./storage";
import { useToast } from "./Toast";
import type { Category } from "./types";
import { YenInput } from "./YenInput";

interface Props {
  onBack: () => void;
  /** 分類が無いとき、分類の画面へ */
  onOpenCategories: () => void;
}

/**
 * 分類の目安の一覧（v1.9.0）：支出の大分類→小分類の並びで、右に月の目安の金額（空欄＝なし）。
 * ここで直しても分類の編集で直しても同じ値（どちらも Category.monthlyTarget）。ホームの目安カード・予算の決め方・集計から開く
 */
export function TargetListView({ onBack, onOpenCategories }: Props) {
  const [categories, setCategories] = useState<Category[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [toast, showToast] = useToast();
  // 大分類はたたんでおき、押すと小分類が開く（v4.0.0。ホームの目安カードと同じ動き。分類が多いと縦に長かったため）
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setOpen((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  const load = useCallback(async () => {
    try {
      setCategories(await getAll("categories"));
      setLoadError("");
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "データを開けませんでした");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const groups = useMemo(() => targetListGroups(categories ?? []), [categories]);

  const change = async (category: Category, value: number | null) => {
    try {
      await saveRecord("categories", withMonthlyTarget(category, value));
      await load();
      showToast("保存しました");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
    }
  };

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={onBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">分類の目安</h1>
      </header>
      <main className="content">
        {loadError && (
          <p className="notice danger" role="alert">
            {loadError}
          </p>
        )}
        <p className="settings-foot">月の目安を入れると、ホームに使った額と並べて出ます。空欄は目安なしです。</p>
        {categories === null && !loadError && <p className="muted">読み込んでいます…</p>}
        {categories !== null && groups.length === 0 && (
          <section className="card">
            <p>目安を入れる支出の分類がありません。</p>
            <div className="actions">
              <button type="button" className="primary-btn" onClick={onOpenCategories}>
                支出の分類を開く
              </button>
            </div>
          </section>
        )}
        {groups.map((g) => (
          <section key={g.parent.id} className="card list-card target-edit-group">
            <div className="target-edit-row parent">
              <span className="target-edit-name">{g.parent.name}</span>
              <YenInput value={g.parent.monthlyTarget ?? null} onChange={(n) => void change(g.parent, n)} ariaLabel={`${g.parent.name}の月の目安`} />
            </div>
            {g.over > 0 ? (
              <p className="field-hint target-edit-note">小分類の合計が大分類の目安を超えています（{formatYen(g.over)}）</p>
            ) : g.showSum ? (
              <p className="field-hint target-edit-note dim">小分類の合計 {formatYen(g.total)}</p>
            ) : null}
            {g.children.length > 0 && (
              <button type="button" className="target-edit-toggle" aria-expanded={open.has(g.parent.id)} onClick={() => toggle(g.parent.id)}>
                <span>
                  小分類 {g.children.length}
                  {(() => {
                    const n = g.children.filter((c) => c.monthlyTarget).length;
                    return n > 0 ? `（目安あり ${n}）` : "";
                  })()}
                </span>
                <Icon name="chevron-right" size={16} />
              </button>
            )}
            {g.children.length > 0 && open.has(g.parent.id) && (
              <ul className="list">
                {g.children.map((c) => (
                  <li key={c.id} className="target-edit-row child">
                    <span className="target-edit-name">{c.name}</span>
                    <YenInput value={c.monthlyTarget ?? null} onChange={(n) => void change(c, n)} ariaLabel={`${c.name}の月の目安`} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}
      </main>
      {toast}
    </>
  );
}
