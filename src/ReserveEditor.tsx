import { useState } from "react";
import { BottomSheet } from "./BottomSheet";
import { validateReserveDraft } from "./reserveLogic";
import { getAll, newBase, saveRecord } from "./storage";
import { similarPlannedForReserve } from "./plannedLogic";
import { formatMonthJa } from "./dateUtils";
import { formatYen } from "./money";
import type { ShowToast } from "./Toast";
import type { PlannedExpense, Reserve } from "./types";
import { YenInput } from "./YenInput";
import { TEXT_MAX } from "./textLimits";

interface EditorProps {
  reserve: Reserve | null;
  reserves: Reserve[];
  showToast: ShowToast;
  onDone: () => void;
  onClose: () => void;
}

/** 取り置きを作る・直す(種類・名前・目標額・使う月) */
export function ReserveEditor({ reserve, reserves, showToast, onDone, onClose }: EditorProps) {
  const [name, setName] = useState(reserve?.name ?? "");
  const [repeat, setRepeat] = useState(reserve?.repeat === true);
  const [target, setTarget] = useState<number | null>(reserve?.targetAmount ?? null);
  const [month, setMonth] = useState(reserve?.targetMonth ?? "");
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  // 似た予定出費（v3.8.0）：新しく作るときだけ、作る前に一度だけ知らせる。もう一度押すとそのまま作る
  const [similar, setSimilar] = useState<PlannedExpense[] | null>(null);
  const isYutori = reserve?.yutori !== undefined; // ゆとりは名前だけ直せる（種類・目標・使う月は固定）
  const error = validateReserveDraft({ name, targetAmount: target, targetMonth: repeat ? "" : month }, reserves, reserve?.id);

  const save = async () => {
    setTouched(true);
    if (error || busy) return;
    setBusy(true);
    try {
      const next: Reserve = { ...(reserve ?? { ...newBase(), name: "" }), name: name.trim() };
      if (isYutori) {
        await saveRecord("reserves", next);
        showToast("名前を直しました");
        onDone();
        return;
      }
      if (repeat) next.repeat = true;
      else delete next.repeat;
      if (target !== null) next.targetAmount = target;
      else delete next.targetAmount;
      if (month !== "" && !repeat) next.targetMonth = month;
      else delete next.targetMonth;
      if (!reserve && similar === null) {
        const found = similarPlannedForReserve(next, await getAll("plannedExpenses"));
        if (found.length > 0) {
          setSimilar(found);
          setBusy(false);
          return;
        }
      }
      await saveRecord("reserves", next);
      showToast(reserve ? "取り置きを更新しました" : "取り置きを作りました");
      onDone();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
      setBusy(false);
    }
  };

  return (
    <BottomSheet title={reserve ? "取り置きを編集" : "取り置きを作る"} onClose={onClose}>
      <div className="form">
        {!isYutori && (
        <div className="field">
          <span className="field-label">種類</span>
          <div className="segmented" role="group" aria-label="取り置きの種類">
            <button type="button" className={`seg${repeat ? "" : " on"}`} aria-pressed={!repeat} onClick={() => setRepeat(false)}>
              1回
            </button>
            <button type="button" className={`seg${repeat ? " on" : ""}`} aria-pressed={repeat} onClick={() => setRepeat(true)}>
              繰り返し
            </button>
          </div>
          <p className="field-hint">
            {repeat
              ? "美容院・洋服など、何度も使う取り置き。払っても閉じません。目標額を1回分の目安にすると、使ったあとに「目標額まで補充」で戻せます。"
              : "旅行・帰省・家電など、1回使ったら終わる取り置き。払ったあとに、残りを戻して閉じるかを選べます。"}
          </p>
        </div>
        )}
        <div className="field">
          <label className="field-label" htmlFor="reserve-name">
            名前
          </label>
          <input maxLength={TEXT_MAX.name} id="reserve-name" className="text-input" type="text" autoComplete="off" value={name} placeholder={repeat ? "例：美容院" : "例：旅行"} autoFocus onChange={(e) => setName(e.target.value)} />
        </div>
        {!isYutori && (
        <div className="field">
          <span className="field-label">{repeat ? "1回分の目安（なくてもよい）" : "目標額（なくてもよい）"}</span>
          <YenInput value={target} onChange={setTarget} ariaLabel="目標額" />
        </div>
        )}
        {!repeat && !isYutori && (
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
              {similar.map((p) => <li key={p.id}>{p.name}（{formatMonthJa(p.month)}・{formatYen(p.amount)}）{p.reserveId ? "・取り置きと結び済み" : ""}</li>)}
            </ul>
            <p>同じ出費なら、予定出費の編集で取り置きを「新しく作る」か、今ある取り置きを選んで結ぶと、二重になりません。別のものなら、このまま作れます。</p>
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
