import { useEffect, useMemo, useState } from "react";
import { BottomSheet, ChoiceSheet, ConfirmSheet } from "./BottomSheet";
import { Icon } from "./Icon";
import { getAll, newBase, saveRecord, saveRecords, saveStores } from "./storage";
import { activeTags, newTagDef, retagExpenses, txTagIds } from "./tagLogic";
import { TagNameSheet } from "./TagNameSheet";
import { useToast } from "./Toast";
import type { TagDef, Transaction } from "./types";

type Action = "rename" | "up" | "down" | "hide" | "delete" | "merge";

/**
 * 設定の「タグ」（v3.0.0）：自分で作るタグの一覧。名前を変える・並べ替える・消す・追加する。
 * 消す・まとめるときはタグを論理削除し、付けていた明細のタグを更新する。
 */
export function TagListView({ onBack }: { onBack: () => void }) {
  const [toast, showToast] = useToast();
  const [tags, setTags] = useState<TagDef[] | null>(null);
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map());
  const [picked, setPicked] = useState<TagDef | null>(null);
  const [sheet, setSheet] = useState<null | "menu" | "rename" | "delete" | "add" | "choose" | "duplicate" | "merge">(null);
  const [target, setTarget] = useState<TagDef | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = async () => {
    const [t, txs] = await Promise.all([getAll("tags"), getAll("transactions")]);
    setTags(t);
    setCounts(countByTag(txs));
  };
  useEffect(() => {
    void reload().catch(() => setTags([]));
  }, []);

  const active = useMemo(() => activeTags(tags ?? []), [tags]);
  const list = active.filter((t) => !t.hidden);
  const hidden = active.filter((t) => t.hidden);
  const [showHidden, setShowHidden] = useState(false);

  const setHidden = async (tag: TagDef, hide: boolean) => {
    await saveRecord("tags", { ...tag, hidden: hide, updatedAt: newBase().updatedAt });
    close();
    await reload();
  };
  const close = () => {
    setSheet(null);
    setPicked(null);
    setTarget(null);
  };

  const move = async (t: TagDef, dir: "up" | "down") => {
    const i = list.findIndex((x) => x.id === t.id);
    const j = dir === "up" ? i - 1 : i + 1;
    if (i < 0 || j < 0 || j >= list.length) return;
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    const now = newBase().updatedAt;
    await saveRecords("tags", next.map((x, k) => ({ ...x, order: list[k].order, updatedAt: now })));
    await reload();
  };

  const onAction = async (a: Action) => {
    if (!picked) return;
    if (a === "rename") return setSheet("rename");
    if (a === "hide") return setHidden(picked, true);
    if (a === "merge") return setSheet("choose");
    if (a === "delete") return setSheet("delete");
    close();
    await move(picked, a);
  };

  const rename = async (name: string) => {
    if (!picked) return;
    await saveRecord("tags", { ...picked, name, updatedAt: newBase().updatedAt });
    close();
    await reload();
    showToast("名前を変えました");
  };

  const add = async (name: string) => {
    await saveRecord("tags", newTagDef(name, tags ?? [], newBase()));
    setSheet(null);
    await reload();
    showToast("タグを追加しました");
  };

  const remove = async (destination?: TagDef) => {
    if (!picked || busy) return;
    setBusy(true);
    try {
      const [transactions, tags] = await Promise.all([getAll("transactions"), getAll("tags")]);
      const source = tags.find((tag) => tag.id === picked.id && tag.deletedAt === null);
      if (!source || (destination && !tags.some((tag) => tag.id === destination.id && tag.deletedAt === null))) {
        throw new Error("タグの一覧が変わりました。開き直してください");
      }
      await saveStores({
        tags: [{ ...source, deletedAt: newBase().updatedAt }],
        transactions: retagExpenses(transactions, source.id, destination?.id),
      });
      close();
      await reload();
      showToast(destination ? "タグをまとめました" : "タグを消しました");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
    } finally {
      setBusy(false);
    }
  };

  const index = picked ? list.findIndex((x) => x.id === picked.id) : -1;
  const destinations = active.filter((t) => t.id !== picked?.id);
  const used = picked ? counts.get(picked.id) ?? 0 : 0;
  const options: Array<{ value: Action; label: string }> = [
    { value: "rename", label: "名前を変える" },
    ...(destinations.length ? [{ value: "merge" as const, label: "まとめる" }] : []),
    ...(index > 0 ? [{ value: "up" as const, label: "上へ" }] : []),
    ...(index >= 0 && index < list.length - 1 ? [{ value: "down" as const, label: "下へ" }] : []),
    { value: "hide", label: "非表示" },
    { value: "delete", label: "消す" },
  ];

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={onBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">タグ</h1>
      </header>
      <main className="content">
        <p className="settings-foot">支出に付ける印です。1つの明細にいくつでも付けられ、集計でタグごとの金額を見られます。</p>
        {tags !== null && list.length === 0 && (
          <section className="card">
            <p className="muted">タグはありません。</p>
          </section>
        )}
        {list.length > 0 && (
          <section className="card list-card">
            <ul className="list" aria-label="タグ">
              {list.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    className="list-row"
                    onClick={() => {
                      setPicked(t);
                      setSheet("menu");
                    }}
                  >
                    <span className="list-main">
                      <span className="list-name">{t.name}</span>
                      <span className="list-sub">付けた明細 {(counts.get(t.id) ?? 0).toLocaleString("ja-JP")}件</span>
                    </span>
                    <Icon name="more" size={18} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <button type="button" className="link-row" onClick={() => setSheet("add")}>
          <span>＋ タグを追加</span>
        </button>
        {hidden.length > 0 && <section className="card list-card">
          <button type="button" className="setting-row" aria-expanded={showHidden} onClick={() => setShowHidden(!showHidden)}>非表示のタグ {hidden.length}件</button>
          {showHidden && <ul className="list">{hidden.map((tag) => (
            <li key={tag.id}>
              <button type="button" className="list-row" onClick={() => void setHidden(tag, false)}>
                <span className="list-name">{tag.name}</span><span>戻す</span>
              </button>
            </li>
          ))}</ul>}
        </section>}
      </main>
      {/* ChoiceSheet は選んだあとに onClose も呼ぶので、メニューを閉じるだけにする（名前を変える・消すのシートを消さない） */}
      {sheet === "menu" && picked && <ChoiceSheet title={picked.name} options={options} value={null} onSelect={(v) => void onAction(v)} onClose={() => setSheet((s) => (s === "menu" ? null : s))} />}
      {sheet === "rename" && picked && <TagNameSheet tags={tags ?? []} editing={picked} onDuplicate={(tag) => { setTarget(tag); setSheet("duplicate"); }} onSave={rename} onClose={close} />}
      {sheet === "add" && <TagNameSheet tags={tags ?? []} onSave={add} onClose={() => setSheet(null)} />}
      {sheet === "choose" && <ChoiceSheet title="まとめる先のタグ"
        options={destinations.map((tag) => ({ value: tag.id, label: tag.hidden ? `${tag.name}（非表示）` : tag.name }))}
        value={null} onSelect={(id) => {
          setTarget(destinations.find((tag) => tag.id === id) ?? null);
          setSheet("merge");
        }} onClose={() => setSheet((s) => s === "choose" ? null : s)} />}
      {sheet === "duplicate" && target && <ConfirmSheet centered title={`「${target.name}」はもうあります。まとめますか`}
        message="" confirmLabel="まとめる" danger onConfirm={() => setSheet("merge")} onClose={() => setSheet("rename")} />}
      {sheet === "merge" && picked && target && <ConfirmSheet centered title="タグをまとめますか"
        message={`「${picked.name}」の${used}件の明細を「${target.name}」にまとめて、「${picked.name}」を消します。元に戻せません。`}
        confirmLabel="まとめる" danger busy={busy} onConfirm={() => void remove(target)} onClose={close} />}
      {sheet === "delete" && picked && (used > 0 ? (
        <BottomSheet centered title={`${used}件の明細で使っています`} onClose={() => { if (!busy) close(); }}>
          <p className="sheet-message">「{picked.name}」を明細から外すと元に戻せません。</p>
          <div className="choice-list">
            <button type="button" className="choice danger-text" disabled={busy} onClick={() => void remove()}>明細から外す</button>
            <button type="button" className="choice" disabled={busy || destinations.length === 0} onClick={() => setSheet("choose")}>別のタグにまとめる</button>
            <button type="button" className="choice" disabled={busy} onClick={close}>キャンセル</button>
          </div>
        </BottomSheet>
      ) : <ConfirmSheet centered title={`「${picked.name}」を消しますか`} message=""
        confirmLabel="消す" danger busy={busy} onConfirm={() => void remove()} onClose={close} />)}
      {toast}
    </>
  );
}

/** タグごとの、付けている明細の数（消した明細は数えない） */
function countByTag(txs: readonly Transaction[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const t of txs) {
    if (t.deletedAt !== null || t.type !== "expense") continue;
    for (const id of new Set(txTagIds(t))) m.set(id, (m.get(id) ?? 0) + 1);
  }
  return m;
}
