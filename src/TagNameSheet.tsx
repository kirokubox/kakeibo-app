import { useState } from "react";
import { BottomSheet } from "./BottomSheet";
import { TAG_NAME_MAX, tagNameProblem } from "./tagLogic";
import type { Id, TagDef } from "./types";

interface Props {
  /** 今あるタグ（同じ名前を防ぐ） */
  tags: readonly TagDef[];
  /** 名前を変えるときのタグ（無ければ新しく作る） */
  editing?: TagDef;
  onDuplicate?: (tag: TagDef) => void;
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}

/** タグの名前を入れるシート（v3.0.0。入力のタグの行の「＋ タグを追加」と、設定のタグの一覧から） */
export function TagNameSheet({ tags, editing, onDuplicate, onSave, onClose }: Props) {
  const [name, setName] = useState(editing?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  const selfId: Id | undefined = editing?.id;
  const duplicate = onDuplicate && tags.find((t) => t.deletedAt === null && t.id !== selfId && t.name === name.trim());
  const problem = tagNameProblem(name, duplicate ? [] : tags, selfId);
  const unchanged = editing !== undefined && name.trim() === editing.name;

  const save = async () => {
    setTouched(true);
    if (problem !== null || unchanged || busy) return;
    if (duplicate) return onDuplicate?.(duplicate);
    setBusy(true);
    try {
      await onSave(name.trim());
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      title={editing ? "タグの名前を変える" : "タグを追加"}
      onClose={onClose}
      footer={
        <button type="button" className="primary-btn save-btn" disabled={busy || unchanged || (touched && problem !== null)} onClick={() => void save()}>
          {editing ? "保存" : "追加"}
        </button>
      }
    >
      <div className="form">
        <div className="field">
          <label className="field-label" htmlFor="tag-name">
            名前
          </label>
          <input
            id="tag-name"
            className="text-input"
            type="text"
            value={name}
            maxLength={TAG_NAME_MAX}
            autoComplete="off"
            autoFocus
            placeholder="例：旅行、見直したい、仕事"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void save();
            }}
          />
          {touched && problem !== null && <p className="field-error">{problem}</p>}
        </div>
      </div>
    </BottomSheet>
  );
}
