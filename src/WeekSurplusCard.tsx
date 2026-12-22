import { useState } from "react";
import { ChoiceSheet } from "./BottomSheet";
import { formatMonthDayWeekday } from "./dateUtils";
import { ReserveEditor } from "./ReserveEditor";
import { splitReserves } from "./reserveLogic";
import type { ShowToast } from "./Toast";
import type { Id, Reserve, Settings } from "./types";
import { surplusChoices, withSurplusChoice } from "./weekSurplusLogic";
import type { SurplusChoice } from "./weekSurplusLogic";

interface Props {
  settings: Settings;
  reserves: Reserve[];
  today: string;
  onSave: (next: Settings) => Promise<void>;
  /** 目的別のお金を足したあと（一覧を読み直してもらう） */
  onAdded: () => void;
  showToast: ShowToast;
}

const KEEP = "__keep__";
const ADD = "__add__";
const KEEP_LABEL = "使える額に残す";

/** 予算の決め方の「週の余り」：使える額に残すか、移す先を選ぶ（v4.9.0）。選ぶとすぐ保存し、次の週から効く */
export function WeekSurplusCard({ settings, reserves, today, onSave, onAdded, showToast }: Props) {
  const [sheet, setSheet] = useState<null | "pick" | "add">(null);
  const [busy, setBusy] = useState(false);
  const { current, next, from } = surplusChoices(settings, reserves, today);
  const byId = new Map(reserves.filter((r) => r.deletedAt === null).map((r) => [r.id, r]));
  const nameOf = (id: Id | null) => (id === null ? KEEP_LABEL : byId.get(id)?.name ?? KEEP_LABEL);
  const chosen = next.reserveId ? byId.get(next.reserveId) : undefined;
  const unusable = next.reserveId !== null && (!chosen || !!chosen.closedAt);
  const changing = current.reserveId !== next.reserveId || current.subtractOverspend !== next.subtractOverspend;
  const fromText = formatMonthDayWeekday(from);

  const change = async (choice: SurplusChoice, name: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await onSave(withSurplusChoice(settings, reserves, today, choice));
      showToast(`${fromText}からの週の余りは、${choice.reserveId === null ? "使える額に残します" : `「${name}」へ移します`}`, 5000);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h2>週の余り</h2>
      <div className="field">
      <button type="button" className="select-btn" aria-label="週の余りの行き先" disabled={busy} onClick={() => setSheet("pick")}>
        <span>{nameOf(next.reserveId)}{chosen?.closedAt ? "（閉じています）" : ""}</span>
      </button>
      <p className="field-hint">
        {unusable
          ? "行き先が閉じているので、余りは使える額に残ります。"
          : next.reserveId === null
            ? "週の予算が余っても、お金は動きません。"
            : "週の予算が余ったら、週明けにここへ移ります。後から明細を直すと、移した額も合わせ直します。"}
      </p>
      {changing && <p className="field-hint">{fromText}に始まる週から変わります。今週までは「{nameOf(current.reserveId)}」のままです。</p>}
      </div>
      {next.reserveId !== null && !unusable && (
        <label className="toggle-row">
          <span>
            予算を超えた週は、ここから引く
            <span className="field-hint block">オフのときは、超えた分は使える額から出ます</span>
          </span>
          <input
            type="checkbox"
            checked={next.subtractOverspend}
            disabled={busy}
            onChange={(e) => void change({ reserveId: next.reserveId, subtractOverspend: e.target.checked }, nameOf(next.reserveId))}
          />
        </label>
      )}
      {sheet === "pick" && (
        <ChoiceSheet
          title="週の余り"
          value={next.reserveId ?? KEEP}
          options={[
            { value: KEEP, label: KEEP_LABEL },
            ...splitReserves(reserves).open.map((r) => ({ value: r.id, label: r.name })),
            { value: ADD, label: "＋ 目的別のお金を追加" },
          ]}
          onSelect={(v) => {
            if (v === ADD) window.setTimeout(() => setSheet("add"), 0); // 選んだあとに選択のシートが閉じてから開く
            else if (v === KEEP) void change({ reserveId: null, subtractOverspend: false }, "");
            else void change({ reserveId: v, subtractOverspend: v === next.reserveId && next.subtractOverspend }, nameOf(v));
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "add" && (
        <ReserveEditor
          reserve={null}
          reserves={reserves}
          initialPurpose="spend"
          showToast={showToast}
          onDone={(saved) => {
            setSheet(null);
            onAdded();
            void change({ reserveId: saved.id, subtractOverspend: false }, saved.name);
          }}
          onClose={() => setSheet(null)}
        />
      )}
    </section>
  );
}
