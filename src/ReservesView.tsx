import { useMemo, useState } from "react";
import type { BudgetBundle } from "./budgetStore";
import { formatMonthJa } from "./dateUtils";
import { Icon } from "./Icon";
import { formatYen } from "./money";
import { Yen } from "./Yen";
import { ReserveDetailView } from "./ReserveDetailView";
import { ReserveEditor } from "./ReserveEditor";
import { needsAttention, PURPOSE_LABELS, RESERVE_LABEL, reserveBalances, reserveSpentIn, savingPhase, splitReserves, targetParts, totalReserveBalance } from "./reserveLogic";
import { currentMonthSpan } from "./budgetLogic";
import { plannedNotesByReserve } from "./plannedLogic";
import type { ShowToast } from "./Toast";
import type { Id, Reserve, ReserveMove, Settings, Transaction } from "./types";

/** 一覧の上の説明 */
export const RESERVE_INTRO = "使える額から、目的ごとにお金を分けられます。口座のお金は動きません。";

interface RowsProps {
  reserves: Reserve[];
  balances: ReadonlyMap<Id, number>;
  moves: readonly ReserveMove[];
  transactions: readonly Transaction[];
  /** 「今月使った額」の期間（設定の月の始まりで区切る） */
  month: { start: string; end: string };
  /** 結んでいる予定出費の説明（取り置きのid → 「予定：帰省 2027-01」） */
  plannedNotes?: ReadonlyMap<Id, string>;
  today: string;
  onOpen: (id: Id) => void;
}

/** 目的別のお金の行（名前・種類に合う補足・残高） */
export function ReserveRows({ reserves, balances, moves, transactions, month: monthSpan, plannedNotes, today, onOpen }: RowsProps) {
  return (
    <ul className="list">
      {reserves.map((r) => {
        const balance = Math.max(0, balances.get(r.id) ?? 0);
        const phase = savingPhase(r.id, moves);
        const note = targetParts(r, balance, phase);
        const use = r.targetMonth ? `${formatMonthJa(r.targetMonth)}に使う` : "";
        const month = r.purpose === "save" ? `${PURPOSE_LABELS.save}${use ? `・${use}` : ""}` : r.repeat ? "くり返し使う" : use;
        return (
          <li key={r.id}>
            <button type="button" className="list-row" onClick={() => onOpen(r.id)}>
              <span className="list-main">
                <span className="list-name">{r.name}</span>
                {r.purpose === "spend" && <span className="list-sub">{PURPOSE_LABELS.spend}・今月使った額 <Yen value={reserveSpentIn(moves, transactions, r.id, monthSpan)} />{r.monthlyGuide !== undefined && <>（目安 <Yen value={r.monthlyGuide} />）</>}</span>}
                {r.purpose !== "spend" && (note || month) && <span className="list-sub">{month}{month && note && "・"}{note && <>{note.label} <Yen value={note.target} />{note.left !== null && (note.left > 0 ? <>まであと<Yen value={note.left} /></> : "に届いています")}</>}</span>}
                {needsAttention(r, balance, today, phase) && <span className="list-sub caution">足りません</span>}
                {plannedNotes?.get(r.id) && <span className="list-sub">{plannedNotes.get(r.id)}</span>}
              </span>
              <span className="list-amount"><Yen value={balance} /></span>
              <Icon name="chevron-right" size={18} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

interface Props {
  bundle: BudgetBundle;
  today: string;
  /** いまの使える額(入れすぎの案内に使う) */
  usable: number | null;
  settings: Settings;
  initialOpenId?: Id | null;
  initialAdding?: boolean;
  onBack: () => void;
  onChanged: () => void;
  showToast: ShowToast;
}

/** 目的別のお金の一覧の画面(ホームの行・見通しタブから開く)。行を押すと出し入れの履歴 */
export function ReservesView({ bundle, today, usable, settings, initialOpenId = null, initialAdding = false, onBack, onChanged, showToast }: Props) {
  const [openId, setOpenId] = useState<Id | null>(initialOpenId);
  const [adding, setAdding] = useState(initialAdding);
  const { open, closed } = useMemo(() => splitReserves(bundle.reserves), [bundle.reserves]);
  const balances = useMemo(() => reserveBalances(bundle.reserveMoves), [bundle.reserveMoves]);
  const total = totalReserveBalance(bundle.reserves, bundle.reserveMoves);
  const month = useMemo(() => currentMonthSpan(settings, today), [settings, today]);
  const plannedNotes = useMemo(() => plannedNotesByReserve(bundle.plannedExpenses), [bundle.plannedExpenses]);
  const opened = openId ? bundle.reserves.find((r) => r.id === openId && r.deletedAt === null) : undefined;

  if (opened) {
    return (
      <ReserveDetailView reserve={opened} bundle={bundle} today={today} usable={usable} settings={settings} onBack={() => setOpenId(null)} onChanged={onChanged} showToast={showToast} />
    );
  }

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={onBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">{RESERVE_LABEL}</h1>
        <button type="button" className="text-btn" onClick={() => setAdding(true)}>
          追加
        </button>
      </header>
      <main className="content">
        <section className="card summary">
          <p className="summary-label">合計</p>
          <p className="summary-main"><Yen value={total} /></p>
          <p className="summary-note">使える額からは、この分を先に外しています。</p>
        </section>
        {open.length === 0 ? (
          <section className="card">
            <p className="field-hint list-intro">{RESERVE_INTRO}</p>
            <p>まだありません。趣味のお金や旅行の貯金など、分けておきたいお金があるときに作ります。</p>
          </section>
        ) : (
          <section className="card list-card">
            <p className="field-hint list-intro">{RESERVE_INTRO}</p>
            <ReserveRows reserves={open} balances={balances} moves={bundle.reserveMoves} transactions={bundle.transactions} month={month} plannedNotes={plannedNotes} today={today} onOpen={setOpenId} />
          </section>
        )}
        {closed.length > 0 && (
          <>
            <h2 className="list-group-title">閉じたもの</h2>
            <section className="card list-card">
              <ReserveRows reserves={closed} balances={balances} moves={bundle.reserveMoves} transactions={bundle.transactions} month={month} plannedNotes={plannedNotes} today={today} onOpen={setOpenId} />
            </section>
          </>
        )}
      </main>
      {adding && (
        <ReserveEditor
          reserve={null}
          reserves={bundle.reserves}
          showToast={showToast}
          onDone={() => {
            setAdding(false);
            onChanged();
          }}
          onClose={() => setAdding(false)}
        />
      )}
    </>
  );
}
