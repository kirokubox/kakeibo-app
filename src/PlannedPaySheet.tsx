import { useState } from "react";
import { BottomSheet } from "./BottomSheet";
import { formatMonthJa } from "./dateUtils";
import { formatYen } from "./money";
import { plannedRemaining } from "./plannedLogic";
import type { PlannedChoice } from "./plannedStore";
import type { PlannedExpense } from "./types";

interface Props {
  /** 候補の予定。2件以上なら、先にどの予定の支払いかを選ぶ */
  candidates: readonly PlannedExpense[];
  /** 今回の支払い額 */
  paid: number;
  onChoose: (planned: PlannedExpense, choice: PlannedChoice) => void;
  /** そのまま（予定は変えない）。閉じたときも同じ */
  onKeep: () => void;
}

/** 予定出費に結んだお金で払ったあと、予定をどうするか聞くシート（v4.9.0） */
export function PlannedPaySheet({ candidates, paid, onChoose, onKeep }: Props) {
  const [picked, setPicked] = useState<PlannedExpense | null>(candidates.length === 1 ? candidates[0] : null);
  if (!picked) {
    return (
      <BottomSheet title="どの予定出費の支払いですか" onClose={onKeep}>
        <ul className="choice-list">
          {candidates.map((p) => (
            <li key={p.id}>
              <button type="button" className="choice" onClick={() => setPicked(p)}>
                <span className="choice-text">
                  <span className="choice-label">{p.name}</span>
                  <span className="choice-desc">{formatMonthJa(p.month)}・{formatYen(p.amount)}</span>
                </span>
              </button>
            </li>
          ))}
          <li>
            <button type="button" className="choice" onClick={onKeep}>
              <span className="choice-label">予定とは別の支払い</span>
            </button>
          </li>
        </ul>
      </BottomSheet>
    );
  }
  const remaining = plannedRemaining(picked, paid);
  return (
    <BottomSheet title={`予定出費「${picked.name}」`} onClose={onKeep}>
      <p className="sheet-message">
        予定 {formatYen(picked.amount)}・今回の支払い {formatYen(paid)}
      </p>
      <ul className="choice-list">
        {remaining !== null && (
          <li>
            <button type="button" className="choice" onClick={() => onChoose(picked, "partial")}>
              <span className="choice-text">
                <span className="choice-label">残り{formatYen(remaining)}にする</span>
                <span className="choice-desc">まだ払う分を、予定に残します</span>
              </span>
            </button>
          </li>
        )}
        <li>
          <button type="button" className="choice" onClick={() => onChoose(picked, "done")}>
            <span className="choice-text">
              <span className="choice-label">済みにする</span>
              <span className="choice-desc">{picked.repeatMonths ? `次回も${formatYen(picked.amount)}で予定を作ります` : "この予定の支払いは終わりです"}</span>
            </span>
          </button>
        </li>
        <li>
          <button type="button" className="choice" onClick={onKeep}>
            <span className="choice-text">
              <span className="choice-label">そのまま</span>
              <span className="choice-desc">予定は{formatYen(picked.amount)}のまま残ります</span>
            </span>
          </button>
        </li>
      </ul>
    </BottomSheet>
  );
}
