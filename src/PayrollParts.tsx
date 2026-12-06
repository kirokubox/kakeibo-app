// 給料明細のひな形と毎月の入力で共通の部品
import type { ReactNode } from "react";
import { AccountPanel } from "./AccountPanel";
import { CategoryPanel } from "./CategoryPanel";
import { selectableAccounts, selectableCategoryGroups } from "./entryLogic";
import { formatYen } from "./money";
import { Yen } from "./Yen";
import { PAYROLL_KIND_LABELS } from "./payrollLogic";
import type { PayrollLineKind, PayrollTotals } from "./payrollLogic";
import type { SettingsTarget } from "./settingsTarget";
import type { Account, Category, Id } from "./types";
import { YenInput } from "./YenInput";
import { TEXT_MAX } from "./textLimits";

/** 行の行き先（支給・控除＝分類、天引きで払う後払い＝資産）を選ぶパネル */
export function TargetPanel({
  kind,
  currentId,
  accounts,
  categories,
  payAccountId,
  onPick,
  onClose,
  onOpenSettings,
}: {
  kind: PayrollLineKind;
  currentId: Id | null;
  accounts: readonly Account[];
  categories: readonly Category[];
  /** 天引きで払う後払いでは、入金する資産（給料が入る資産）は選べないようにする */
  payAccountId: Id | null;
  onPick: (id: Id) => void;
  onClose: () => void;
  /** 分類の追加・編集を設定から開く（渡さなければ出さない。v1.9.0） */
  onOpenSettings?: (target: SettingsTarget) => void;
}) {
  if (kind === "settlement") {
    return (
      <AccountPanel
        title="後払いの資産（社員証など）"
        accounts={selectableAccounts(accounts, currentId)}
        selectedId={currentId}
        lastUsedId={null}
        disabledId={payAccountId}
        onSelect={onPick}
        onClose={onClose}
      />
    );
  }
  const categoryKind = kind === "pay" ? "income" : "expense";
  return (
    <CategoryPanel
      groups={selectableCategoryGroups(categories, categoryKind, currentId)}
      selectedId={currentId}
      onSelect={onPick}
      onClose={onClose}
      onAdd={onOpenSettings && ((parentId) => onOpenSettings({ page: "categories", kind: categoryKind, ...(parentId ? { newLeafIn: parentId } : { newGroup: true }) }))}
      onEdit={onOpenSettings && ((parentId) => onOpenSettings({ page: "categories", kind: categoryKind, groupId: parentId }))}
    />
  );
}

interface RowProps {
  kind: PayrollLineKind;
  targetName: string;
  label: string;
  amount: number;
  /** 行の先頭（毎月の入力のチェックなど） */
  leading?: ReactNode;
  /** 行の末尾（↑↓・削除など） */
  trailing?: ReactNode;
  dim?: boolean;
  disabled?: boolean;
  /** 行の下に足すもの（「毎月変わる」のチェックなど） */
  extra?: ReactNode;
  onPickTarget: () => void;
  onLabel: (label: string) => void;
  onAmount: (amount: number) => void;
}

/** 給料明細の1行：1段目に行き先（分類／資産）、2段目に項目名と金額 */
export function PayrollLineRow({ kind, targetName, label, amount, leading, trailing, dim, disabled, extra, onPickTarget, onLabel, onAmount }: RowProps) {
  return (
    <li className={`payroll-line${dim ? " off" : ""}`}>
      <div className="payroll-line-top">
        {leading}
        <button type="button" className="select-btn" onClick={onPickTarget} disabled={disabled}>
          <span>{targetName || <span className="entry-ph">{kind === "settlement" ? "資産を選ぶ" : "分類を選ぶ"}</span>}</span>
        </button>
        {trailing}
      </div>
      <div className="payroll-line-bottom">
        <input
          maxLength={TEXT_MAX.short}
          className="text-input"
          type="text"
          autoComplete="off"
          placeholder={kind === "pay" ? "項目名（例 通勤費）" : kind === "deduction" ? "項目名（例 所得税）" : "項目名（例 社員食堂）"}
          aria-label={`${PAYROLL_KIND_LABELS[kind]}の項目名`}
          value={label}
          disabled={disabled}
          onChange={(e) => onLabel(e.target.value)}
        />
        <YenInput value={amount === 0 ? null : amount} onChange={(n) => onAmount(n ?? 0)} ariaLabel={`${label || PAYROLL_KIND_LABELS[kind]}の金額`} />
      </div>
      {extra}
    </li>
  );
}

/** 画面の下の「支給 計 − 控除 計 − 後払い 計 ＝ 手取り」 */
export function TakeHome({ totals }: { totals: PayrollTotals }) {
  return (
    <div className="take-home" aria-live="polite">
      <span className="calc-term">支給 計 <Yen value={totals.pay} /></span>{" "}
      <span className="calc-term">− 控除 計 <Yen value={totals.deduction} /></span>{" "}
      <span className="calc-term">− 天引き後払い 計 <Yen value={totals.settlement} /></span>{" "}
      <span className="calc-term">＝ 手取り</span>
      <strong className={totals.takeHome < 0 ? "neg" : undefined}><Yen value={totals.takeHome} /></strong>
    </div>
  );
}

interface EntryRowProps {
  label: string;
  targetName: string;
  amount: number;
  enabled: boolean;
  kindLabel: string;
  onToggle: (enabled: boolean) => void;
  onOpen: () => void;
  onAmount: (amount: number) => void;
}

/**
 * 毎月の入力の1行（v1.7.0）：「☑ 項目名 …… 金額」。毎月触るのは ☑（今月その項目があるか）と金額だけ。
 * 項目名と分類は文字で見せ、押すと開いて直す
 */
export function PayrollEntryRow({ label, targetName, amount, enabled, kindLabel, onToggle, onOpen, onAmount }: EntryRowProps) {
  return (
    <li className={`payroll-entry-row${enabled ? "" : " off"}`}>
      <input type="checkbox" className="line-check" aria-label={`${label || kindLabel}を入れる`} checked={enabled} onChange={(e) => onToggle(e.target.checked)} />
      <button type="button" className="payroll-entry-name" onClick={onOpen} aria-label={`${label || kindLabel}を編集`}>
        <span className="payroll-entry-label">{label || <span className="entry-ph">項目名</span>}</span>
        <span className="payroll-entry-target">{targetName || "分類を選ぶ"}</span>
      </button>
      <YenInput value={amount === 0 ? null : amount} onChange={(n) => onAmount(n ?? 0)} ariaLabel={`${label || kindLabel}の金額`} />
    </li>
  );
}
