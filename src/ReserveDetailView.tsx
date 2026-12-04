import { useMemo, useState } from "react";
import { BottomSheet, ConfirmSheet } from "./BottomSheet";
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
import { assignWarning, balanceOf, lastSpend, moveHistory, moveTitle, newMove, planTransfer, refillAmount, reserveTypeLabel, shouldOfferCloseAfterTransfer, targetParts, transferShortfalls, transferTargets, validateAssign, validateRelease, validateTransfer } from "./reserveLogic";
import { newBase, saveRecord, saveStores } from "./storage";
import type { ShowToast } from "./Toast";
import type { Id, Reserve } from "./types";
import { YenInput } from "./YenInput";
import { YUTORI_INTRO, YUTORI_INTRO_AUTO, withYutoriSetting } from "./yutoriLogic";

type Sheet = null | "assign" | "release" | "transfer" | "close" | "closeConfirm" | "edit" | "delete";

interface Props {
  reserve: Reserve;
  bundle: BudgetBundle;
  today: string;
  usable: number | null;
  /** 予算を自分で決めているか（ゆとりの説明の出し分け） */
  manualBudget: boolean;
  onBack: () => void;
  onChanged: () => void;
  showToast: ShowToast;
}

/** 取り置き1つの画面：残高、入れる・戻す、出し入れの履歴 */
export function ReserveDetailView({ reserve, bundle, today, usable, manualBudget, onBack, onChanged, showToast }: Props) {
  const [sheet, setSheet] = useState<Sheet>(null);
  /** 移したあと、残高0の1回きりの取り置きを閉じるか聞く（移す元） */
  const [offerClose, setOfferClose] = useState(false);
  const isYutori = reserve.yutori !== undefined;
  const balance = balanceOf(reserve.id, bundle.reserveMoves);
  const history = useMemo(() => moveHistory(reserve.id, bundle.reserveMoves), [reserve.id, bundle.reserveMoves]);
  const txById = useMemo(() => new Map(bundle.transactions.map((t) => [t.id, t])), [bundle.transactions]);
  const note = targetParts(reserve, balance);
  const plannedNote = plannedNotesByReserve(bundle.plannedExpenses).get(reserve.id);
  const closed = !!reserve.closedAt;
  const last = lastSpend(reserve.id, bundle.reserveMoves);
  const refill = closed ? 0 : refillAmount(reserve, balance);
  const [refilling, setRefilling] = useState(false);
  const doRefill = () => {
    if (refill <= 0 || refilling) return;
    setRefilling(true);
    saveRecord("reserveMoves", newMove(newBase(), reserve.id, "assign", refill, today))
      .then(() => {
        showToast(`${formatYen(refill)}を補充しました`);
        onChanged();
      })
      .catch(fail)
      .finally(() => setRefilling(false));
  };
  const fail = (e: unknown) => showToast(e instanceof Error ? e.message : "保存できませんでした");

  const names = useMemo(() => new Map(bundle.reserves.map((r) => [r.id, r.name])), [bundle.reserves]);
  const nameOf = (id: Id) => names.get(id) ?? "取り置き";

  const items: MenuItem[] = [{ label: isYutori ? "名前を直す" : "名前や目標を直す", onSelect: () => setSheet("edit") }];
  if (!isYutori) items.push(
    closed
      ? {
          label: "また使う（閉じるのをやめる）",
          onSelect: () => {
            const next: Reserve = { ...reserve };
            delete next.closedAt;
            saveRecord("reserves", next)
              .then(() => {
                showToast("取り置きを開きました");
                onChanged();
              })
              .catch(fail);
          },
        }
      : { label: "閉じる", onSelect: () => setSheet(balance > 0 ? "close" : "closeConfirm") },
  );
  if (balance === 0 && !isYutori) items.push({ label: "削除", onSelect: () => setSheet("delete"), danger: true });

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
          {reserve.targetMonth && <p className="summary-note">{formatMonthJa(reserve.targetMonth)}に使う</p>}
          {note && <p className="summary-note">{note.label} <Yen value={note.target} />{note.left !== null && (note.left > 0 ? <>まであと<Yen value={note.left} /></> : "に届いています")}</p>}
          {plannedNote && <p className="summary-note">{plannedNote}</p>}
          {reserve.repeat && last && (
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
          {refill > 0 && (
            <div className="actions center">
              <button type="button" className="secondary-btn" disabled={refilling} onClick={doRefill}>
                目標額まで補充（{formatYen(refill)}）
              </button>
            </div>
          )}
        </section>
        {reserve.yutori && (
          <section className="card yutori-card" aria-label="ゆとりの説明と設定">
            <p className="field-hint">
              {YUTORI_INTRO}
              {!manualBudget && YUTORI_INTRO_AUTO}
            </p>
            <label className="toggle-row">
              <span>週の余りを自動で入れる</span>
              <input
                type="checkbox"
                checked={reserve.yutori.autoWeekSurplus}
                onChange={(e) => {
                  saveRecord("reserves", withYutoriSetting(reserve, { autoWeekSurplus: e.target.checked }))
                    .then(onChanged)
                    .catch(fail);
                }}
              />
            </label>
            <label className="toggle-row">
              <span>
                予算を超えた週は、ゆとりから引く
                <span className="field-hint block">オフのときは、超えた分は使える額から出ます</span>
              </span>
              <input
                type="checkbox"
                checked={reserve.yutori.subtractOverspend}
                onChange={(e) => {
                  saveRecord("reserves", withYutoriSetting(reserve, { subtractOverspend: e.target.checked }))
                    .then(onChanged)
                    .catch(fail);
                }}
              />
            </label>
          </section>
        )}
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
          message="残高が0円になりました。閉じた取り置きは、一覧の下にまとめます。"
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
        <BottomSheet title="取り置きを閉じる" onClose={() => setSheet(null)}>
          <p className="sheet-message">残っている{formatYen(balance)}を使える額に戻しますか。</p>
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
            <button type="button" className="secondary-btn" onClick={() => closeOnly("残したまま閉じました")}>
              残したまま閉じる
            </button>
            <button type="button" className="text-btn" onClick={() => setSheet(null)}>
              やめる
            </button>
          </div>
        </BottomSheet>
      )}
      {sheet === "closeConfirm" && (
        <ConfirmSheet title="取り置きを閉じますか" message="閉じた取り置きは、一覧の下にまとめます。" confirmLabel="閉じる" onConfirm={() => closeOnly("閉じました")} onClose={() => setSheet(null)} />
      )}
      {sheet === "delete" && (
        <ConfirmSheet
          title="この取り置きを削除しますか"
          message="残高が0円の取り置きだけ削除できます。結んだ予定出費の取り置きは外れます。"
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
}

/** 入れる・戻すの金額を入れるシート（予定出費の「この予定のために取っておく」からも使う） */
export function ReserveMoveSheet({ kind, balance, usable, onSave, onClose, created, reserveName }: MoveProps) {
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
    <BottomSheet title={created ? `取り置き「${created.name}」に入れる` : kind === "assign" ? "取り置きに入れる" : "使える額に戻す"} onClose={onClose}>
      <p className="field-hint">{reserveName ?? created?.name ?? "取り置き"}　残高 <Yen value={balance} />{kind === "assign" && usable !== null && <>　使える額 <Yen value={usable} /></>}</p>
      <p className="sheet-message">
        {created
          ? "予定出費と一緒に取り置きを作りました。今いくら入れますか（あとで入れてもかまいません）。入れた額は使える額から外れます。"
          : kind === "assign" ? "使える額から、この金額を外します。" : <>戻せるのは残高の<Yen value={balance} />までです。</>}
      </p>
      <div className="field"><span className="field-label">金額</span><div className="amount-inline">
        <YenInput value={amount} onChange={setAmount} autoFocus={!created} ariaLabel="金額" />
        {kind === "release" && <button type="button" className="secondary-btn" onClick={() => setAmount(balance)}>全部</button>}
      </div></div>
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
      <div className="sheet-actions">
        <button type="button" className="secondary-btn" onClick={onClose}>
          {created ? "あとで入れる" : "やめる"}
        </button>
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
    <BottomSheet title={`「${from.name}」から移す`} onClose={onClose}>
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
      <div className="sheet-actions">
        <button type="button" className="secondary-btn" onClick={onClose}>
          やめる
        </button>
        <button type="button" className="primary-btn" disabled={busy || error !== null || !to} onClick={() => void save()}>
          移す
        </button>
      </div>
    </BottomSheet>
  );
}
