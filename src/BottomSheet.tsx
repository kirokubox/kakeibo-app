import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Icon } from "./Icon";
import { useBackdropClose } from "./useBackdropClose";

interface SheetProps {
  title: string;
  handlesDiscard?: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  headerAction?: ReactNode;
  centered?: boolean;
}

/** シート右上の×（帯に「キャンセル」を置かない代わりの閉じる手段） */
export function SheetClose({ onClick, label = "閉じる", disabled }: { onClick: () => void; label?: string; disabled?: boolean }) {
  return (
    <button type="button" className="icon-btn small" aria-label={label} disabled={disabled} onClick={onClick}>
      <Icon name="close" size={20} />
    </button>
  );
}

/** 下から出るシート。選択肢・確認・短い入力で使う（段階3の入力でも使う形） */
export function BottomSheet({ handlesDiscard = false, title, onClose, children, footer, headerAction, centered }: SheetProps) {
  const sheet = useRef<HTMLDivElement>(null);
  const [confirming, setConfirming] = useState(false);
  const requestClose = () => {
    if (!handlesDiscard && sheet.current?.hasAttribute("data-edited")) setConfirming(true);
    else onClose();
  };
  const backdrop = useBackdropClose(requestClose);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      const layers = document.querySelectorAll('[role="dialog"],[role="alertdialog"]');
      if (layers[layers.length - 1] !== sheet.current) return;
      e.preventDefault();
      requestClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, handlesDiscard]);

  return (<>
    <div className={centered ? "sheet-backdrop centered-sheet" : "sheet-backdrop"} {...backdrop}>
      <div className={`sheet${footer ? " sheet-with-footer" : ""}`} ref={sheet} role="dialog" aria-modal="true" aria-label={title}
        onClickCapture={event => {
          const button = event.target instanceof Element && event.target.closest("button");
          if (!button || button.closest('[role="dialog"]') !== sheet.current || !sheet.current?.hasAttribute("data-edited") || handlesDiscard) return;
          if (button.getAttribute("aria-label") !== "閉じる" && button.textContent?.trim() !== "キャンセル") return;
          event.stopPropagation();
          event.preventDefault();
          requestClose();
        }}>
        <button hidden type="button" data-dismiss onClick={requestClose} />
        <div className="sheet-head">
          <h2>{title}</h2>{headerAction}
        </div>
        {footer ? <><div className="sheet-body">{children}</div><div className="sheet-footer">{footer}</div></> : children}
      </div>
    </div>
    {confirming && <ConfirmSheet title="入力を破棄" message="入力した内容を破棄しますか？"
      confirmLabel="破棄" danger onConfirm={() => { setConfirming(false); onClose(); }}
      onClose={() => setConfirming(false)} />}
  </>);
}

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

interface ChoiceProps<T extends string> {
  title: string;
  options: ReadonlyArray<ChoiceOption<T>>;
  value: T | null;
  onSelect: (value: T) => void;
  onClose: () => void;
}

/** 選択肢のボトムシート。選ぶとすぐ閉じる */
export function ChoiceSheet<T extends string>({ title, options, value, onSelect, onClose }: ChoiceProps<T>) {
  return (
    <BottomSheet title={title} onClose={onClose}>
      <ul className="choice-list">
        {options.map((o) => (
          <li key={o.value}>
            <button
              type="button"
              className={`choice${o.value === value ? " selected" : ""}`}
              aria-pressed={o.value === value}
              onClick={() => {
                onSelect(o.value);
                onClose();
              }}
            >
              <span className="choice-text">
                <span className="choice-label">{o.label}</span>
                {o.description && <span className="choice-desc">{o.description}</span>}
              </span>
              {o.value === value && <Icon name="check" size={20} />}
            </button>
          </li>
        ))}
      </ul>
    </BottomSheet>
  );
}

interface ConfirmProps {
  centered?: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** 確認のシート */
export function ConfirmSheet({ title, message, confirmLabel, cancelLabel = "キャンセル", danger, busy, centered, onConfirm, onClose }: ConfirmProps) {
  return (
    <BottomSheet title={title} onClose={() => { if (!busy) onClose(); }} centered={centered}>
      {message && <p className="sheet-message">{message}</p>}
      <div className="sheet-actions">
        <button type="button" className="secondary-btn" disabled={busy} onClick={onClose}>
          {cancelLabel}
        </button>
        <button type="button" className={danger ? "danger-btn" : "primary-btn"} disabled={busy} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </BottomSheet>
  );
}
