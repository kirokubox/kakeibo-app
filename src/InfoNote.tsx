import { useState, type ReactNode } from "react";

/**
 * 1回読めば要らない説明を、押したときだけ出す（v1.1.0。`44` K1・K2）。
 * いつも出ている長い説明は自作っぽさの元なので、「見方 ⓘ」のような小さいボタンの中へ入れる。
 */
export function InfoNote({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="info-note">
      <button type="button" className="info-toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {label}
        <span className="info-mark" aria-hidden="true">i</span>
      </button>
      {open && <div className="info-body">{children}</div>}
    </div>
  );
}
