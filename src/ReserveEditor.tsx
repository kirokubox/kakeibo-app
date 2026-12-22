import { useState } from "react";
import { BottomSheet } from "./BottomSheet";
import { PURPOSE_DESCRIPTIONS, PURPOSE_LABELS, RESERVE_LABEL, validateReserveDraft } from "./reserveLogic";
import { getAll, newBase, saveRecord } from "./storage";
import { similarPlannedForReserve } from "./plannedLogic";
import { formatMonthJa } from "./dateUtils";
import { formatYen } from "./money";
import type { ShowToast } from "./Toast";
import type { PlannedExpense, Reserve, ReservePurpose } from "./types";
import { YenInput } from "./YenInput";
import { TEXT_MAX } from "./textLimits";

interface EditorProps {
  reserve: Reserve | null;
  reserves: Reserve[];
  showToast: ShowToast;
  /** 新しく作るときに選んでおく種類。変えられる */
  initialPurpose?: ReservePurpose;
  /** 保存したもの（作った直後に選ぶときに使う） */
  onDone: (saved: Reserve) => void;
  onClose: () => void;
}

const PURPOSES: ReservePurpose[] = ["spend", "save"];

/** 目的別のお金を作る・直す（種類・名前・月の目安／目標額・使う月） */
export function ReserveEditor({ reserve, reserves, showToast, initialPurpose = "spend", onDone, onClose }: EditorProps) {
  const [name, setName] = useState(reserve?.name ?? "");
  /** null＝未選択（v4.8.0 までに作ったもの）。選ぶまでは今まで通りの欄と動きのまま */
  const [purpose, setPurpose] = useState<ReservePurpose | null>(reserve ? (reserve.purpose ?? null) : initialPurpose);
  // 旧「くり返し」の targetAmount は「1回分の目安」。目標額とは別に持ち、種類を選んでも自動では入れない
  const oldRepeat = reserve?.repeat === true && !reserve.purpose;
  const [oldGuide, setOldGuide] = useState<number | null>(oldRepeat ? (reserve.targetAmount ?? null) : (reserve?.oldGuide ?? null));
  const [target, setTarget] = useState<number | null>(oldRepeat ? null : (reserve?.targetAmount ?? null));
  const [guide, setGuide] = useState<number | null>(reserve?.monthlyGuide ?? null);
  const [month, setMonth] = useState(reserve?.targetMonth ?? "");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  // 似た予定出費（v3.8.0）：新しく作るときだけ、作る前に一度だけ知らせる。もう一度押すとそのまま作る
  const [similar, setSimilar] = useState<PlannedExpense[] | null>(null);
  const error = validateReserveDraft({ name, targetAmount: purpose === null && oldRepeat ? oldGuide : target, monthlyGuide: guide, targetMonth: month }, reserves, reserve?.id);
  /** 今の種類の欄が空のときだけ見せる、前の金額（押したときだけ使う） */
  const earlier = purpose === "spend" && guide === null
    ? (oldGuide !== null ? { label: "これまでの1回分の目安", amount: oldGuide, use: setGuide, button: "月の目安に使う" } : target !== null ? { label: "これまでの目標額", amount: target, use: setGuide, button: "月の目安に使う" } : null)
    : purpose === "save" && target === null && oldGuide !== null ? { label: "これまでの1回分の目安", amount: oldGuide, use: setTarget, button: "目標額に使う" } : null;

  const save = async () => {
    setTouched(true);
    if (error || busy) return;
    setBusy(true);
    try {
      // 閉じ方（repeat）は種類と関係なく今のまま。新しく作るものは、使い切っても自動で閉じない
      const next: Reserve = { ...(reserve ?? { ...newBase(), name: "", repeat: true }), name: name.trim() };
      const put = <K extends "targetAmount" | "monthlyGuide" | "oldGuide">(key: K, value: number | null) => {
        if (value !== null) next[key] = value;
        else delete next[key];
      };
      if (purpose === null && oldRepeat) put("targetAmount", oldGuide);
      else {
        // 今の種類で見えていない欄の値も消さない（種類を戻せばまた出る）
        put("targetAmount", target);
        put("monthlyGuide", guide);
        put("oldGuide", oldGuide);
      }
      if (purpose) next.purpose = purpose;
      if (month !== "") next.targetMonth = month;
      else delete next.targetMonth;
      if (!reserve && similar === null) {
        const found = similarPlannedForReserve(purpose === "save" ? next : { name: next.name }, await getAll("plannedExpenses"));
        if (found.length > 0) {
          setSimilar(found);
          setBusy(false);
          return;
        }
      }
      const saved = await saveRecord("reserves", next);
      showToast(reserve ? `「${saved.name}」を更新しました` : `「${saved.name}」を作りました`);
      onDone(saved);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
      setBusy(false);
    }
  };

  return (
    <BottomSheet title={reserve ? `${RESERVE_LABEL}を編集` : `${RESERVE_LABEL}を追加`} onClose={onClose}>
      <div className="form">
        {!reserve && <p className="field-hint">使える額から、目的ごとにお金を分けられます。口座のお金は動きません。</p>}
        <div className="field">
          <span className="field-label">種類{purpose === null ? "　未選択" : ""}</span>
          <div className="segmented" role="group" aria-label="種類">
            {PURPOSES.map((p) => (
              <button key={p} type="button" className={`seg${purpose === p ? " on" : ""}`} aria-pressed={purpose === p} onClick={() => setPurpose(p)}>
                {PURPOSE_LABELS[p]}
              </button>
            ))}
          </div>
          <p className="field-hint">{purpose === null ? "未選択のままでも、今まで通り使えます。" : `${PURPOSE_DESCRIPTIONS[purpose]}。`}</p>
          {reserve && !reserve.repeat && purpose !== null && <p className="field-hint">使い切ると、自動で閉じます（前からの設定のまま）。</p>}
        </div>
        <div className="field">
          <label className="field-label" htmlFor="reserve-name">
            名前
          </label>
          <input maxLength={TEXT_MAX.name} id="reserve-name" className="text-input" type="text" autoComplete="off" value={name} placeholder={purpose === "save" ? "例：旅行" : "例：趣味"} autoFocus onChange={(e) => setName(e.target.value)} />
        </div>
        {purpose === "spend" && (
          <div className="field">
            <span className="field-label">月の目安（なくてもよい）</span>
            <YenInput value={guide} onChange={setGuide} ariaLabel="月の目安" />
          </div>
        )}
        {purpose === null && oldRepeat && reserve?.yutori === undefined && (
          <div className="field">
            <span className="field-label">1回分の目安（なくてもよい）</span>
            <YenInput value={oldGuide} onChange={setOldGuide} ariaLabel="1回分の目安" />
          </div>
        )}
        {(purpose === "save" || (purpose === null && !oldRepeat)) && (
          <div className="field">
            <span className="field-label">目標額（なくてもよい）</span>
            <YenInput value={target} onChange={setTarget} ariaLabel="目標額" />
          </div>
        )}
        {earlier && (
          <div className="earlier-amount">
            <span className="field-hint">{earlier.label} {formatYen(earlier.amount)}</span>
            <button type="button" className="text-btn" onClick={() => earlier.use(earlier.amount)}>{earlier.button}</button>
          </div>
        )}
        {(purpose === "save" || (purpose === null && !oldRepeat)) && (
          <div className="field">
            <label className="field-label" htmlFor="reserve-month">
              使う月（なくてもよい）
            </label>
            <input id="reserve-month" className="date-input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
          </div>
        )}
        {touched && error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {similar && similar.length > 0 && (
          <div className="notice warning" role="status">
            <p>似た予定出費があります。</p>
            <ul className="info-list">
              {similar.map((p) => <li key={p.id}>{p.name}（{formatMonthJa(p.month)}・{formatYen(p.amount)}）{p.reserveId ? `・${RESERVE_LABEL}と結び済み` : ""}</li>)}
            </ul>
            <p>同じ出費なら、予定出費の編集で、目的別のお金を「新しく作る」か、今あるものを選んで結ぶと、二重になりません。別のものなら、このまま作れます。</p>
          </div>
        )}
        <button type="button" className="text-btn" onClick={onClose}>キャンセル</button>
      </div>
      <div className="sheet-actions save-band">
        <button type="button" className="primary-btn" disabled={busy} onClick={() => void save()}>
          {similar && similar.length > 0 ? "このまま作る" : "保存"}
        </button>
      </div>
    </BottomSheet>
  );
}
