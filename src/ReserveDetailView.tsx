import { useMemo, useState } from "react";
import { BottomSheet, ConfirmSheet, SheetClose } from "./BottomSheet";
import type { BudgetBundle } from "./budgetStore";
import { formatMonthJa, nowIso } from "./dateUtils";
import { Icon } from "./Icon";
import { KebabMenu } from "./KebabMenu";
import type { MenuItem } from "./KebabMenu";
import { formatYen } from "./money";
import { Yen } from "./Yen";
import { shortDate } from "./periodLogic";
import { ReserveEditor } from "./ReserveEditor";
import { plannedNotesByReserve } from "./plannedLogic";
import { assignCandidates, assignWarning, balanceOf, lastSpend, moveHistory, moveTitle, newMove, planTransfer, RESERVE_LABEL, reserveSpentIn, reserveTypeLabel, savingPhase, shouldOfferCloseAfterTransfer, targetParts, transferShortfalls, transferTargets, validateAssign, validateRelease, validateTransfer } from "./reserveLogic";
import type { AssignCandidate } from "./reserveLogic";
import { currentMonthSpan } from "./budgetLogic";
import { newBase, saveRecord, saveStores } from "./storage";
import type { ShowToast } from "./Toast";
import type { Id, Reserve, Settings } from "./types";
import { YenInput } from "./YenInput";
import { reopenReserve, surplusChoices } from "./weekSurplusLogic";

type Sheet = null | "assign" | "release" | "transfer" | "close" | "closeConfirm" | "edit" | "delete";

interface Props {
  reserve: Reserve;
  bundle: BudgetBundle;
  today: string;
  usable: number | null;
  settings: Settings;
  onBack: () => void;
  onChanged: () => void;
  showToast: ShowToast;
}

/** 目的別のお金1つの画面：残高、入れる・戻す・移す、出し入れの履歴 */
export function ReserveDetailView({ reserve, bundle, today, usable, settings, onBack, onChanged, showToast }: Props) {
  const [sheet, setSheet] = useState<Sheet>(null);
  /** 移したあと、残高0の1回きりの取り置きを閉じるか聞く（移す元） */
  const [offerClose, setOfferClose] = useState(false);
  const balance = balanceOf(reserve.id, bundle.reserveMoves);
  const history = useMemo(() => moveHistory(reserve.id, bundle.reserveMoves), [reserve.id, bundle.reserveMoves]);
  const txById = useMemo(() => new Map(bundle.transactions.map((t) => [t.id, t])), [bundle.transactions]);
  const phase = useMemo(() => savingPhase(reserve.id, bundle.reserveMoves), [reserve.id, bundle.reserveMoves]);
  const note = targetParts(reserve, balance, phase);
  const candidates = assignCandidates(reserve, balance, phase);
  const spentThisMonth = reserve.purpose === "spend" ? reserveSpentIn(bundle.reserveMoves, bundle.transactions, reserve.id, currentMonthSpan(settings, today)) : 0;
  /** 週の余りの行き先になっているか（今週・次の週から） */
  const surplus = settings.budgetMode === "none" ? null : surplusChoices(settings, bundle.reserves, today);
  const surplusNote = !surplus || reserve.closedAt ? null
    : surplus.next.reserveId === reserve.id ? (surplus.current.reserveId === reserve.id ? "週の余りがここへ移ります。" : "次の週から、週の余りがここへ移ります。")
    : surplus.current.reserveId === reserve.id ? "週の余りがここへ移るのは、今週の分までです。" : null;
  const plannedNote = plannedNotesByReserve(bundle.plannedExpenses).get(reserve.id);
  const closed = !!reserve.closedAt;
  const last = lastSpend(reserve.id, bundle.reserveMoves);
  const fail = (e: unknown) => showToast(e instanceof Error ? e.message : "保存できませんでした");

  const names = useMemo(() => new Map(bundle.reserves.map((r) => [r.id, r.name])), [bundle.reserves]);
  const nameOf = (id: Id) => names.get(id) ?? RESERVE_LABEL;

  const items: MenuItem[] = [{ label: "編集", onSelect: () => setSheet("edit") }];
  items.push(
    closed
      ? {
          label: "また使う（閉じるのをやめる）",
          onSelect: () => {
            saveRecord("reserves", reopenReserve(reserve, today, settings.weekStart))
              .then(() => {
                showToast(`「${reserve.name}」をまた使えるようにしました`);
                onChanged();
              })
              .catch(fail);
          },
        }
      : { label: "閉じる", onSelect: () => setSheet(balance > 0 ? "close" : "closeConfirm") },
  );
  if (balance === 0) items.push({ label: "削除", onSelect: () => setSheet("delete"), danger: true });

  const closeOnly = (message: string) => {
    saveRecord("reserves", { ...reserve, closedAt: nowIso() })
      .then(() => {
        showToast(message);
        setSheet(null);
        onChanged();
      })
      .catch(fail);
  };

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={onBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">{reserve.name}</h1>
        <KebabMenu items={items} />
      </header>
      <main className="content">
        <section className="card summary">
          <p className="summary-label">
            残高{closed ? "（閉じています）" : ""}・{reserveTypeLabel(reserve)}
          </p>
          <p className="summary-main"><Yen value={balance} /></p>
          {reserve.purpose === "spend" && (
            <p className="summary-note">
              今月使った額 <Yen value={spentThisMonth} />{reserve.monthlyGuide !== undefined && <>・月の目安 <Yen value={reserve.monthlyGuide} /></>}
            </p>
          )}
          {reserve.purpose !== "spend" && reserve.targetMonth && <p className="summary-note">{formatMonthJa(reserve.targetMonth)}に使う</p>}
          {note && <p className="summary-note">{note.label} <Yen value={note.target} />{note.left !== null && (note.left > 0 ? <>まであと<Yen value={note.left} /></> : "に届いています")}</p>}
          {plannedNote && <p className="summary-note">{plannedNote}</p>}
          {!reserve.purpose && reserve.repeat && last && (
            <p className="summary-note">
              前回 {shortDate(last.date)}・{formatYen(last.amount)}
            </p>
          )}
          <div className="actions center">
            <button type="button" className="primary-btn" onClick={() => setSheet("assign")}>
              入れる
            </button>
            <button type="button" className="secondary-btn" disabled={balance <= 0} onClick={() => setSheet("release")}>
              戻す
            </button>
            {balance > 0 && transferTargets(bundle.reserves, reserve.id).length > 0 && (
              <button type="button" className="secondary-btn" onClick={() => setSheet("transfer")}>
                移す
              </button>
            )}
          </div>
          {surplusNote && <p className="summary-note">{surplusNote}変更は「予算の決め方」でできます。</p>}
          {reserve.purpose === "save" && !closed && phase === "usedUp" && !plannedNote && (
            <div className="actions center">
              <span className="summary-note">使い切りました。</span>
              <button type="button" className="text-btn" onClick={() => setSheet("closeConfirm")}>閉じる</button>
            </div>
          )}
        </section>
        <h2 className="list-group-title">出し入れの履歴</h2>
        {history.length === 0 ? (
          <section className="card">
            <p>まだ出し入れはありません。</p>
          </section>
        ) : (
          <section className="card list-card">
            <ul className="list">
              {history.map((m) => {
                const t = m.txId ? txById.get(m.txId) : undefined;
                return (
                  <li key={m.id} className="list-row static">
                    <span className="list-main">
                      <span className="list-name">{moveTitle(m, nameOf)}</span>
                      <span className="list-sub">
                        {shortDate(m.date)}
                        {t ? `・${t.content || "（内容なし）"}` : ""}
                      </span>
                    </span>
                    <span className="list-amount">
                      {m.kind === "assign" ? "＋" : "−"}
                      {formatYen(m.amount)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </main>

      {sheet === "assign" && (
        <ReserveMoveSheet
          kind="assign"
          reserveName={reserve.name}
          candidates={candidates}
          balance={balance}
          usable={usable}
          onSave={async (amount) => {
            await saveRecord("reserveMoves", newMove(newBase(), reserve.id, "assign", amount, today));
            showToast(`${formatYen(amount)}を入れました`);
            onChanged();
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "release" && (
        <ReserveMoveSheet
          kind="release"
          reserveName={reserve.name}
          balance={balance}
          usable={usable}
          onSave={async (amount) => {
            await saveRecord("reserveMoves", newMove(newBase(), reserve.id, "release", amount, today));
            showToast(`${formatYen(amount)}を使える額に戻しました`);
            onChanged();
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "transfer" && (
        <TransferSheet
          from={reserve}
          balance={balance}
          bundle={bundle}
          today={today}
          onSave={async (to, amount) => {
            await saveStores({ reserveMoves: planTransfer({ fromId: reserve.id, toId: to.id, amount, date: today, transferId: newBase().id, makeBase: () => newBase() }) });
            showToast(`${formatYen(amount)}を「${to.name}」へ移しました`);
            if (shouldOfferCloseAfterTransfer(reserve, balance - amount)) setOfferClose(true);
            onChanged();
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {offerClose && (
        <ConfirmSheet
          title={`「${reserve.name}」を閉じますか`}
          message="残高が0円になりました。閉じたものは、一覧の下にまとめます。"
          confirmLabel="閉じる"
          cancelLabel="開いたまま"
          onConfirm={() => {
            setOfferClose(false);
            closeOnly("閉じました");
          }}
          onClose={() => setOfferClose(false)}
        />
      )}
      {sheet === "close" && (
        <BottomSheet title={`「${reserve.name}」を閉じる`} onClose={() => setSheet(null)}>
          <p className="sheet-message">残っている{formatYen(balance)}を使える額に戻して、閉じます。</p>
          <div className="sheet-actions stack">
            <button
              type="button"
              className="primary-btn"
              onClick={() => {
                saveStores({
                  reserveMoves: [newMove(newBase(), reserve.id, "release", balance, today)],
                  reserves: [{ ...reserve, closedAt: nowIso() }],
                })
                  .then(() => {
                    showToast("使える額に戻して、閉じました");
                    setSheet(null);
                    onChanged();
                  })
                  .catch(fail);
              }}
            >
              戻して閉じる
            </button>
            <button type="button" className="text-btn" onClick={() => setSheet(null)}>
              キャンセル
            </button>
          </div>
        </BottomSheet>
      )}
      {sheet === "closeConfirm" && (
        <ConfirmSheet title={`「${reserve.name}」を閉じますか`} message="閉じたものは、一覧の下にまとめます。履歴は残ります。" confirmLabel="閉じる" onConfirm={() => closeOnly("閉じました")} onClose={() => setSheet(null)} />
      )}
      {sheet === "delete" && (
        <ConfirmSheet
          title={`「${reserve.name}」を削除しますか`}
          message="残高が0円のときだけ削除できます。結んだ予定出費からは外れます。"
          confirmLabel="削除する"
          danger
          onConfirm={() => {
            const linked = bundle.plannedExpenses
              .filter((p) => p.deletedAt === null && p.reserveId === reserve.id)
              .map((p) => {
                const next = { ...p };
                delete next.reserveId;
                return next;
              });
            saveStores({ reserves: [{ ...reserve, deletedAt: nowIso() }], plannedExpenses: linked })
              .then(() => {
                showToast("削除しました");
                onChanged();
                onBack();
              })
              .catch(fail);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "edit" && (
        <ReserveEditor
          reserve={reserve}
          reserves={bundle.reserves}
          showToast={showToast}
          onDone={() => {
            setSheet(null);
            onChanged();
          }}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  );
}

interface MoveProps {
  kind: "assign" | "release";
  balance: number;
  usable: number | null;
  onSave: (amount: number) => Promise<void>;
  onClose: () => void;
  /** 予定出費と一緒に取り置きを作った直後に開くとき（v1.4.2）：取り置きの名前・最初に入れておく額。
   *  このときはテンキーを自動で開かない（保存した直後に「金額」のテンキーだけが見え、予定出費の入力が残ったように見えたため） */
  created?: { name: string; amount: number };
  reserveName?: string;
  /** 入れる額の候補。押すと金額の欄に入る（保存するまで決まらない） */
  candidates?: readonly AssignCandidate[];
}

/** 入れる・戻すの金額を入れるシート（予定出費の「この予定のために取っておく」からも使う） */
export function ReserveMoveSheet({ kind, balance, usable, onSave, onClose, created, reserveName, candidates = [] }: MoveProps) {
  const [amount, setAmount] = useState<number | null>(created ? created.amount : null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const error = kind === "assign" ? validateAssign(amount) : validateRelease(amount, balance);
  const warning = kind === "assign" ? assignWarning(amount, usable) : null;

  const save = async () => {
    if (error || amount === null || busy) return;
    setBusy(true);
    try {
      await onSave(amount);
      onClose();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "保存できませんでした");
      setBusy(false);
    }
  };

  return (
    <BottomSheet title={kind === "assign" ? `「${created?.name ?? reserveName ?? RESERVE_LABEL}」に入れる` : "使える額に戻す"} onClose={onClose} headerAction={<SheetClose onClick={onClose} label={created ? "あとで" : "閉じる"} />}>
      <p className="field-hint">{reserveName ?? created?.name ?? RESERVE_LABEL}　残高 <Yen value={balance} />{kind === "assign" && usable !== null && <>　使える額 <Yen value={usable} /></>}</p>
      <p className="sheet-message">
        {created
          ? "予定出費と一緒に作りました。今いくら入れますか（あとで入れてもかまいません）。入れた額は使える額から外れます。"
          : kind === "assign" ? "使える額から、この金額を外します。" : <>戻せるのは残高の<Yen value={balance} />までです。</>}
      </p>
      <div className="field"><span className="field-label">金額</span><div className="amount-inline">
        <YenInput value={amount} onChange={setAmount} autoFocus={!created && candidates.length === 0} ariaLabel="金額" />
        {kind === "release" && <button type="button" className="secondary-btn" onClick={() => setAmount(balance)}>全部</button>}
      </div>
      {candidates.length > 0 && (
        <div className="chips assign-candidates">
          {candidates.map((c) => (
            <button key={c.label} type="button" className={`chip${amount === c.amount ? " on" : ""}`} aria-pressed={amount === c.amount} onClick={() => setAmount(c.amount)}>{c.label}</button>
          ))}
        </div>
      )}
      </div>
      {warning && (
        <p className="field-hint caution-note" role="status">
          {warning}。入れることはできます。
        </p>
      )}
      {(amount !== null && error) || failure ? (
        <p className="field-error" role="alert">
          {failure || error}
        </p>
      ) : null}
      <div className="sheet-actions save-band">
        <button type="button" className="primary-btn" disabled={busy || error !== null} onClick={() => void save()}>
          {kind === "assign" ? "入れる" : "戻す"}
        </button>
      </div>
    </BottomSheet>
  );
}

interface TransferProps {
  from: Reserve;
  balance: number;
  bundle: BudgetBundle;
  today: string;
  onSave: (to: Reserve, amount: number) => Promise<void>;
  onClose: () => void;
}

/** 取り置きから取り置きへ移すシート：移す先・金額（残高まで）。日付は今日 */
function TransferSheet({ from, balance, bundle, today, onSave, onClose }: TransferProps) {
  const targets = useMemo(() => transferTargets(bundle.reserves, from.id), [bundle.reserves, from.id]);
  const [toId, setToId] = useState<Id>(targets[0]?.id ?? "");
  const [amount, setAmount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const to = targets.find((r) => r.id === toId);
  const error = validateTransfer(amount, balance);
  const shortfalls = amount !== null && error === null ? transferShortfalls(from.id, amount, bundle.reserveMoves, bundle.plannedExpenses) : [];

  const save = async () => {
    if (error || !to || amount === null || busy) return;
    setBusy(true);
    try {
      await onSave(to, amount);
      onClose();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "保存できませんでした");
      setBusy(false);
    }
  };

  return (
    <BottomSheet title={`「${from.name}」から移す`} onClose={onClose} headerAction={<SheetClose onClick={onClose} />}>
      <p className="field-hint">{from.name}　残高 <Yen value={balance} /></p>
      <p className="sheet-message">
        移せるのは残高の<Yen value={balance} />までです。日付は今日（{shortDate(today)}）です。
      </p>
      <div className="pair-row">
        <div className="field pair-grow"><label className="field-label" htmlFor="transfer-to">移す先</label>
          <select id="transfer-to" className="text-input" value={toId} onChange={(e) => setToId(e.target.value)}>
            {targets.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </div>
        <div className="field pair-amount"><span className="field-label">金額</span><div className="amount-inline">
          <YenInput value={amount} onChange={setAmount} ariaLabel="金額" />
          <button type="button" className="secondary-btn" onClick={() => setAmount(balance)}>全部</button>
        </div></div>
      </div>
      {shortfalls.map((f) => (
        <p key={f.name} className="field-hint caution-note" role="status">
          予定出費「{f.name}」に{formatYen(f.short)}足りなくなります。移すことはできます。
        </p>
      ))}
      {(amount !== null && error) || failure ? (
        <p className="field-error" role="alert">
          {failure || error}
        </p>
      ) : null}
      <div className="sheet-actions save-band">
        <button type="button" className="primary-btn" disabled={busy || error !== null || !to} onClick={() => void save()}>
          移す
        </button>
      </div>
    </BottomSheet>
  );
}
