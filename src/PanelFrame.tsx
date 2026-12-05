import type { ReactNode } from "react";
import { Icon } from "./Icon";

/** 入力画面の下に出すパネルの枠（見出しと右上の×） */
export function PanelFrame({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <section className="panel" aria-label={title}>
      <div className="panel-head">
        <h2>{title}</h2>
        <button type="button" className="icon-btn small" aria-label="閉じる" onClick={onClose}>
          <Icon name="close" size={20} />
        </button>
      </div>
      {children}
    </section>
  );
}

/** 選ぶパネルの下の「＋ 追加」「編集」（選ぶ場所から、その項目を直せるようにする。v1.9.0） */
export function PanelLinks({ links }: { links: Array<{ label: string; onClick: () => void }> }) {
  if (links.length === 0) return null;
  return (
    <div className="panel-links">
      {links.map((l) => (
        <button key={l.label} type="button" className="text-btn" onClick={l.onClick}>
          {l.label}
        </button>
      ))}
    </div>
  );
}
