import { useMemo, useState } from "react";
import { BottomSheet, ChoiceSheet, ConfirmSheet } from "./BottomSheet";
import type { BudgetBundle } from "./budgetStore";
import { formatMonthJa, nowIso } from "./dateUtils";
import { formatYen } from "./money";
import { Yen } from "./Yen";
import { shortDate } from "./periodLogic";
import { doneCandidates, isPlannedDone, partialsChanged, plannedRemaining, refreshPartials, visiblePlanned, planSetAside, plannedStatuses, reopenWithNext, repeatText, similarReservesForPlanned, skipPlanned, sortPlanned, validatePlannedDraft } from "./plannedLogic";
import { applyPlannedChoice, savePlannedPaid } from "./plannedStore";
import { PlannedPaySheet } from "./PlannedPaySheet";
import { NumberSheet } from "./NumberSheet";
import { ReserveMoveSheet } from "./ReserveDetailView";
import { assignCandidates, balanceOf, newMove, RESERVE_LABEL, reserveBalances, savingPhase, splitReserves } from "./reserveLogic";
import { newBase, saveRecord, saveStores } from "./storage";
import type { ShowToast } from "./Toast";
import type { PlannedExpense, Reserve, Transaction } from "./types";
import { YenInput } from "./YenInput";
import { TEXT_MAX } from "./textLimits";

interface Props {
  bundle: BudgetBundle;
  today: string;
  /** いまの使える額（取り置きに入れるときの案内に使う） */
  usable: number | null;
  onChanged: () => void;
  /** 「払った」：予定出費の名前・金額・取り置きを入れた入力画面を開く（v1.2.0） */
  onPay: (p: PlannedExpense) => void;
  showToast: ShowToast;
}

/** 取り置きの選択欄で「新しく作る」を表す値（v1.4.0） */
const NEW_RESERVE = "__new__";

/** 予定出費の一覧の上の説明 */
export const PLANNED_INTRO = "先の月に出ていくと分かっている出費。「目的別のお金」で、今のうちから使える額から分けておけます";

/** 選んでいる間に、予定か明細が変わっていて書かなかったとき */
const PLANNED_STALE = "予定か明細が変わっていたので、記録していません。もう一度選んでください";

type Sheet = { kind: "assign"; planned: PlannedExpense; reserve: Reserve; created?: boolean } | { kind: "menu"; planned: PlannedExpense } | { kind: "edit"; planned: PlannedExpense | null } | { kind: "done"; planned: PlannedExpense } | { kind: "partial"; planned: PlannedExpense; tx: Transaction } | { kind: "delete"; planned: PlannedExpense } | null;

/** 見通しタブの「予定出費」：一覧・追加・直す・済みにする・削除 */
export function PlannedView({ bundle, today, usable, onChanged, showToast, onPay }: Props) {
  const [sheet, setSheet] = useState<Sheet>(null);

  /** 「取り置き」：結んだ取り置きがなければ作って結び、そのまま「入れる」を開く。あれば「入れる」を開くだけ */
  const setAside = async (p: PlannedExpense) => {
    const plan = planSetAside(p, bundle.reserves, newBase());
    if (plan.kind === "existing") {
      setSheet({ kind: "assign", planned: p, reserve: plan.reserve });
      return;
    }
    try {
      await saveStores({ reserves: [plan.reserve], plannedExpenses: [plan.planned] });
      onChanged();
      setSheet({ kind: "assign", planned: plan.planned, reserve: plan.reserve });
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
    }
  };
  // 済みのものは、その月が終わったら一覧から外す（v1.4.0）
  const active = useMemo(() => sortPlanned(visiblePlanned(bundle.plannedExpenses.filter((p) => p.deletedAt === null), today)), [bundle.plannedExpenses, today]);
  const statuses = useMemo(
    () => plannedStatuses(active, reserveBalances(bundle.reserveMoves)),
    [active, bundle.reserveMoves],
  );
  const txById = useMemo(() => new Map(bundle.transactions.map((t) => [t.id, t])), [bundle.transactions]);
  const reserveName = useMemo(() => new Map(bundle.reserves.map((r) => [r.id, r.name])), [bundle.reserves]);
  const open = active.filter((p) => !isPlannedDone(p));
  const done = active.filter(isPlannedDone);

  const row = (p: PlannedExpense) => {
    const st = statuses.get(p.id);
    const sub: string[] = [formatMonthJa(p.month)];
    if (p.repeatMonths) sub.push(repeatText(p));
    if (isPlannedDone(p)) sub.push("支払い");
    else if (p.reserveId && st) sub.push(`準備済み ${formatYen(st.covered)}`);
    const paid = isPlannedDone(p) ? 0 : (p.partials ?? []).reduce((sum, x) => sum + x.amount, 0);
    return (
      <li key={p.id}>
        <button type="button" className={`list-row${isPlannedDone(p) ? " dim" : ""}`} onClick={() => setSheet({ kind: "menu", planned: p })}>
          <span className="list-main">
            <span className="list-name">{p.name}</span>
            <span className="list-sub">{sub.join("・")}</span>
            {p.reserveId && st && st.shortfall > 0 && !isPlannedDone(p) && <span className="list-sub caution planned-shortfall">足りない <Yen value={st.shortfall} /></span>}
            {paid > 0 && <span className="list-sub">支払った <Yen value={paid} />・右は残り</span>}
            {partialsChanged(p, txById) && <span className="list-sub caution">支払った明細が変わりました。残りの金額を確かめてください</span>}
            {p.reserveId && <span className="list-sub">{RESERVE_LABEL}：{reserveName.get(p.reserveId) ?? "（なし）"}</span>}
          </span>
          <span className="list-amount"><Yen value={p.amount} /></span>
        </button>
      </li>
    );
  };

  return (
    <section className="card list-card outlook-section" aria-label="予定出費">
      <h2 className="list-head">
        <span>予定出費</span>
        <button type="button" className="text-btn" onClick={() => setSheet({ kind: "edit", planned: null })}>
          追加
        </button>
      </h2>
      <p className="field-hint list-intro">{PLANNED_INTRO}</p>
      {active.length === 0 ? (
        <p className="empty-note small">予定出費はまだありません。月が決まっている先の出費（旅行・車検など）を入れておくと、使える額と見通しに入ります。</p>
      ) : (
        <ul className="list">
          {open.map(row)}
          {done.map(row)}
        </ul>
      )}

      {sheet?.kind === "menu" && (
        <PlannedMenu
          planned={sheet.planned}
          onSetAside={() => void setAside(sheet.planned)}
          onEdit={() => setSheet({ kind: "edit", planned: sheet.planned })}
          onDone={() => setSheet({ kind: "done", planned: sheet.planned })}
          onPay={() => {
            setSheet(null);
            onPay(sheet.planned);
          }}
          onSkip={() => {
            const before = sheet.planned;
            const skipped = skipPlanned(before, nowIso());
            if (!skipped) return;
            saveRecord("plannedExpenses", skipped)
              .then(() => {
                showToast(`見送りました。次は${formatMonthJa(skipped.month)}`, 6000, {
                  label: "元に戻す",
                  onClick: () => {
                    saveRecord("plannedExpenses", before)
                      .then(() => {
                        showToast("見送りを取り消しました");
                        onChanged();
                      })
                      .catch((e) => showToast(e instanceof Error ? e.message : "保存できませんでした"));
                  },
                });
                setSheet(null);
                onChanged();
              })
              .catch((e) => showToast(e instanceof Error ? e.message : "保存できませんでした"));
          }}
          onReopen={() => {
            saveStores({ plannedExpenses: reopenWithNext(sheet.planned, bundle.plannedExpenses, nowIso()) })
              .then(() => {
                showToast("支払いを取り消しました");
                setSheet(null);
                onChanged();
              })
              .catch((e) => showToast(e instanceof Error ? e.message : "保存できませんでした"));
          }}
          onDelete={() => setSheet({ kind: "delete", planned: sheet.planned })}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "assign" && (
        <ReserveMoveSheet
          kind="assign"
          reserveName={sheet.reserve.name}
          created={sheet.created ? { name: sheet.reserve.name, amount: sheet.planned.amount } : undefined}
          balance={balanceOf(sheet.reserve.id, bundle.reserveMoves)}
          candidates={sheet.created ? undefined : assignCandidates(sheet.reserve, balanceOf(sheet.reserve.id, bundle.reserveMoves), savingPhase(sheet.reserve.id, bundle.reserveMoves))}
          usable={usable}
          onSave={async (amount) => {
            await saveRecord("reserveMoves", newMove(newBase(), sheet.reserve.id, "assign", amount, today));
            showToast(`${formatYen(amount)}を「${sheet.reserve.name}」に入れました`);
            onChanged();
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "edit" && (
        <PlannedEditor
          onDelete={sheet.planned ? () => setSheet({ kind: "delete", planned: sheet.planned! }) : undefined}
          planned={sheet.planned}
          bundle={bundle}
          today={today}
          showToast={showToast}
          onDone={(created) => {
            onChanged();
            // 取り置きも一緒に作ったら、そのまま「入れる」を開く（「取り置き」と同じ流れ）
            setSheet(created ? { kind: "assign", planned: created.planned, reserve: created.reserve, created: true } : null);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "done" && (
        <DoneSheet
          planned={sheet.planned}
          bundle={bundle}
          onPick={(txId) => {
            const tx = txId ? (txById.get(txId) ?? null) : null;
            // 予定より少ない支払いは、残りをどうするか聞く（黙って済みにすると、残りが見通しから消えるため。v4.9.0）
            if (tx && tx.amount < sheet.planned.amount) {
              setSheet({ kind: "partial", planned: sheet.planned, tx });
              return;
            }
            const { planned } = sheet;
            setSheet(null); // 先に閉じて、二度押しで二度書かない
            (tx ? applyPlannedChoice(planned.id, "done", tx, bundle.reserves) : savePlannedPaid(planned, bundle.reserves).then((next) => ({ next })))
              .then((change) => {
                showToast(!change ? PLANNED_STALE : change.next ? `支払いを記録しました。次は${formatMonthJa(change.next.month)}` : "支払いを記録しました");
                onChanged();
              })
              .catch((e) => showToast(e instanceof Error ? e.message : "保存できませんでした"));
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "partial" && (
        <PlannedPaySheet
          candidates={[sheet.planned]}
          paid={sheet.tx.amount}
          onChoose={(planned, choice) => {
            const { tx } = sheet;
            setSheet(null); // 先に閉じて、二度押しで二度書かない
            applyPlannedChoice(planned.id, choice, tx, bundle.reserves)
              .then((change) => {
                if (!change) showToast(PLANNED_STALE);
                else showToast(choice === "partial" ? `「${planned.name}」を残り${formatYen(plannedRemaining(planned, tx.amount) ?? change.after.amount)}にしました` : change.next ? `支払いを記録しました。次は${formatMonthJa(change.next.month)}` : "支払いを記録しました");
                onChanged();
              })
              .catch((e) => showToast(e instanceof Error ? e.message : "保存できませんでした"));
          }}
          onKeep={() => setSheet(null)}
        />
      )}
      {sheet?.kind === "delete" && (
        <ConfirmSheet
          title="この予定出費を削除しますか"
          message={`「${sheet.planned.name}」を削除します。`}
          confirmLabel="削除する"
          danger
          onConfirm={() => {
            saveRecord("plannedExpenses", { ...sheet.planned, deletedAt: nowIso() })
              .then(() => {
                showToast("削除しました");
                setSheet(null);
                onChanged();
              })
              .catch((e) => showToast(e instanceof Error ? e.message : "削除できませんでした"));
          }}
          onClose={() => setSheet(null)}
        />
      )}
    </section>
  );
}

function PlannedMenu({
  planned,
  onSetAside,
  onEdit,
  onDone,
  onPay,
  onSkip,
  onReopen,
  onDelete,
  onClose,
}: {
  planned: PlannedExpense;
  onSetAside: () => void;
  onEdit: () => void;
  onDone: () => void;
  onPay: () => void;
  onSkip: () => void;
  onReopen: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  return (
    <BottomSheet title={planned.name} onClose={onClose}>
      <ul className="choice-list">
        {!isPlannedDone(planned) && (
          <li>
            <button type="button" className="choice" onClick={onSetAside}>
              <span className="choice-label">{RESERVE_LABEL}</span>
            </button>
          </li>
        )}
        <li>
          <button type="button" className="choice" onClick={onEdit}>
            <span className="choice-label">直す</span>
          </button>
        </li>
        <li>
          {isPlannedDone(planned) ? (
            <button type="button" className="choice" onClick={onReopen}>
              <span className="choice-label">支払いを取り消す</span>
            </button>
          ) : (
            <>
              <button type="button" className="choice" onClick={onPay}>
                <span className="choice-label">支払い（明細を入力）</span>
              </button>
              <button type="button" className="choice" onClick={onDone}>
                <span className="choice-label">明細から支払いを記録</span>
              </button>
              {planned.repeatMonths && (
                <button type="button" className="choice" onClick={onSkip}>
                  <span className="choice-label">見送り</span>
                </button>
              )}
            </>
          )}
        </li>
        <li>
          <button type="button" className="choice danger" onClick={onDelete}>
            <span className="choice-label">削除</span>
          </button>
        </li>
      </ul>
    </BottomSheet>
  );
}

function PlannedEditor({
  planned,
  bundle,
  today,
  showToast,
  onDone,
  onClose,
  onDelete,
}: {
  planned: PlannedExpense | null;
  bundle: BudgetBundle;
  today: string;
  showToast: ShowToast;
  onDone: (created?: { planned: PlannedExpense; reserve: Reserve }) => void;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const [name, setName] = useState(planned?.name ?? "");
  const [month, setMonth] = useState(planned?.month ?? today.slice(0, 7));
  const [amount, setAmount] = useState<number | null>(planned?.amount ?? null);
  const [reserveId, setReserveId] = useState(planned?.reserveId ?? "");
  // 繰り返し（月の単位だけ）：なし／○か月ごと／毎年（＝12か月ごと）
  const [repeatKind, setRepeatKind] = useState<"none" | "months" | "yearly">(!planned?.repeatMonths ? "none" : planned.repeatMonths === 12 ? "yearly" : "months");
  const [repeatN, setRepeatN] = useState(planned?.repeatMonths && planned.repeatMonths !== 12 ? planned.repeatMonths : 6);
  const [nSheet, setNSheet] = useState(false);
  const [reserveSheet, setReserveSheet] = useState(false);
  const repeatMonths = repeatKind === "none" ? undefined : repeatKind === "yearly" ? 12 : repeatN;
  const [busy, setBusy] = useState(false);
  const [touched, setTouched] = useState(false);
  // 似た取り置き（v3.8.0）：取り置きを結ばずに新しく追加するときだけ、追加する前に一度だけ知らせる
  const [similar, setSimilar] = useState<Reserve[] | null>(null);
  const error = validatePlannedDraft({ name, month, amount, repeatMonths });
  // 結べる取り置き：閉じていないもの(いま結んでいるものは閉じていても出す)
  const choices = splitReserves(bundle.reserves).open.concat(bundle.reserves.filter((r) => r.deletedAt === null && r.id === planned?.reserveId && r.closedAt));

  const save = async () => {
    setTouched(true);
    if (error || busy || amount === null) return;
    setBusy(true);
    try {
      const next: PlannedExpense = { ...((planned && refreshPartials(planned, new Map(bundle.transactions.map((t) => [t.id, t])))) ?? { ...newBase(), name: "", month: "", amount: 0 }), name: name.trim(), month, amount };
      if (repeatMonths) next.repeatMonths = repeatMonths;
      else delete next.repeatMonths;
      if (reserveId === NEW_RESERVE) {
        // 取り置きもまとめて作る（v1.4.0）：同じ名前・金額・月の1回きりの取り置きを作って結ぶ。データの形は今までと同じ（別の記録のまま）
        const plan = planSetAside({ ...next, reserveId: undefined }, bundle.reserves, newBase());
        if (plan.kind === "create") {
          await saveStores({ reserves: [plan.reserve], plannedExpenses: [plan.planned] });
          // 通知は出さない（続けて開くシートの見出しと説明に同じことが出る。通知が金額の欄に重なったため。v1.4.2）
          onDone({ planned: plan.planned, reserve: plan.reserve });
          return;
        }
      }
      if (reserveId && reserveId !== NEW_RESERVE) next.reserveId = reserveId;
      else delete next.reserveId;
      if (!planned && !next.reserveId && similar === null) {
        const found = similarReservesForPlanned(next, bundle.reserves);
        if (found.length > 0) {
          setSimilar(found);
          setBusy(false);
          return;
        }
      }
      await saveRecord("plannedExpenses", next);
      showToast(planned ? "予定出費を更新しました" : "予定出費を追加しました");
      onDone();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
      setBusy(false);
    }
  };

  return (
    <BottomSheet title={planned ? "予定出費を編集" : "予定出費を追加"} onClose={onClose}>
      <div className="form">
        <div className="field">
          <label className="field-label" htmlFor="planned-name">
            名前
          </label>
          <input maxLength={TEXT_MAX.name} id="planned-name" className="text-input" type="text" autoComplete="off" value={name} placeholder="例：車検" autoFocus onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label className="field-label" htmlFor="planned-month">
            月
          </label>
          <input id="planned-month" className="date-input" type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
        </div>
        <div className="field">
          <span className="field-label">金額</span>
          <YenInput value={amount} onChange={setAmount} ariaLabel="金額" />
        </div>
        <div className="field">
          <span className="field-label">繰り返し</span>
          <div className="segmented" role="group" aria-label="繰り返し">
            {([["none", "なし"], ["months", "○か月ごと"], ["yearly", "毎年"]] as const).map(([k, label]) => (
              <button key={k} type="button" className={`seg${repeatKind === k ? " on" : ""}`} aria-pressed={repeatKind === k} onClick={() => setRepeatKind(k)}>
                {label}
              </button>
            ))}
          </div>
          {repeatKind === "months" && (
            <button type="button" className="select-btn" style={{ marginTop: "var(--kb-space-2)" }} onClick={() => setNSheet(true)}>
              <span>{repeatN}か月ごと</span>
            </button>
          )}
        </div>
        <div className="field">
          <label className="field-label" htmlFor="planned-reserve">
            {RESERVE_LABEL}（なくてもよい）
          </label>
          <button type="button" id="planned-reserve" className="select-btn" onClick={() => setReserveSheet(true)}>
            <span>{reserveId === "" ? "なし" : reserveId === NEW_RESERVE ? "新しく作る（同じ名前・金額の貯金）" : choices.find((r) => r.id === reserveId)?.name ?? "なし"}</span>
          </button>
          {reserveSheet && (
            <ChoiceSheet
              title={RESERVE_LABEL}
              value={reserveId}
              options={[
                { value: "", label: "なし" },
                ...(!planned?.reserveId ? [{ value: NEW_RESERVE, label: "新しく作る", description: "同じ名前・金額の貯金" }] : []),
                ...choices.map((r) => ({ value: r.id, label: r.name })),
              ]}
              onSelect={setReserveId}
              onClose={() => setReserveSheet(false)}
            />
          )}
          <p className="field-hint">
            {reserveId === NEW_RESERVE
              ? "保存すると、同じ名前・金額・月の貯金を作って結び、入れる額を聞きます。"
              : "結ぶと、その残高ぶんは足りない額から引かれます。"}
          </p>
        </div>
        {touched && error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}
        {similar && similar.length > 0 && (
          <div className="notice warning" role="status">
            <p>似た目的別のお金があります。</p>
            <ul className="info-list">
              {similar.map((r) => <li key={r.id}>{r.name}{r.targetMonth ? `（${formatMonthJa(r.targetMonth)}` : ""}{r.targetAmount !== undefined ? `${r.targetMonth ? "・" : "（"}${formatYen(r.targetAmount)}` : ""}{r.targetMonth || r.targetAmount !== undefined ? "）" : ""}</li>)}
            </ul>
            <p>同じ出費なら、上の「目的別のお金」でそれを選ぶと結べて、二重になりません。別のものなら、このまま追加できます。</p>
          </div>
        )}
        <button type="button" className="text-btn" onClick={onClose}>キャンセル</button>
      </div>
      {nSheet && (
        <NumberSheet
          title="繰り返しの間隔（月）"
          kind="days"
          value={repeatN}
          validate={(n) => (n !== null && Number.isInteger(n) && n >= 1 && n <= 36 ? null : "1〜36か月で入れてください")}
          onSave={(n) => setRepeatN(n)}
          onClose={() => setNSheet(false)}
        />
      )}
      <div className={`sheet-actions save-band${onDelete ? " split" : ""}`}>
        {onDelete && <button type="button" className="secondary-btn danger-text" onClick={onDelete}>削除</button>}
        <button type="button" className="primary-btn" disabled={busy} onClick={() => void save()}>
          {similar && similar.length > 0 && !reserveId ? "このまま追加" : "保存"}
        </button>
      </div>
    </BottomSheet>
  );
}

function DoneSheet({ planned, bundle, onPick, onClose }: { planned: PlannedExpense; bundle: BudgetBundle; onPick: (txId: string | null) => void; onClose: () => void }) {
  const candidates = useMemo(() => doneCandidates(planned, bundle.transactions, bundle.plannedExpenses), [planned, bundle.transactions, bundle.plannedExpenses]);
  return (
    <BottomSheet title="支払い" onClose={onClose}>
      <p className="sheet-message">
        {formatMonthJa(planned.month)}の支出から、この予定出費にあたる明細を選びます。
      </p>
      {candidates.length > 0 && (
        <ul className="list done-candidates">
          {candidates.map((t) => (
            <li key={t.id}>
              <button type="button" className="list-row" onClick={() => onPick(t.id)}>
                <span className="list-main">
                  <span className="list-name">{t.content || "（内容なし）"}</span>
                  <span className="list-sub">
                    {shortDate(t.date)}
                    {planned.reserveId && t.reserveId === planned.reserveId ? "・結んだお金で払った分" : ""}
                  </span>
                </span>
                <span className="list-amount">{formatYen(t.amount)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {candidates.length === 0 && <p className="muted small">その月の支出はありません。</p>}
      <div className="sheet-actions stack">
        <button type="button" className="secondary-btn" onClick={() => onPick(null)}>
          支払い（明細なし）
        </button>
        <button type="button" className="text-btn" onClick={onClose}>
          キャンセル
        </button>
      </div>
    </BottomSheet>
  );
}
