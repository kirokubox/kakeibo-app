import { useEffect, useMemo, useState } from "react";
import { BottomSheet } from "./BottomSheet";
import { shortDate } from "./periodLogic";
import { Icon } from "./Icon";
import { Yen } from "./Yen";
import { outstandingGroups, outstandingSummary } from "./reimburseLogic";
import type { OutstandingGroup, OutstandingItem } from "./reimburseLogic";
import { getReimburseSet } from "./reimburseStore";
import type { Transaction } from "./types";

/** 相手ごとの未回収の一覧（相手の合計と、その中の明細。古い順） */
export function OutstandingList({ groups, onPick, onReturn }: { groups: OutstandingGroup[]; onPick: (item: OutstandingItem) => void; /** 「返ってきた」（v1.4.0）。渡したときだけ各行に出す */ onReturn?: (item: OutstandingItem) => void }) {
  return (
    <div className="outstanding-groups">
      {groups.map((g) => (
        <section key={g.counterparty} className="card list-card outstanding-group">
          <h2 className="list-head">
            <span>{g.counterparty}</span>
            {g.items.length > 1 && <span><Yen value={g.remaining} /></span>}
          </h2>
          <ul className="list">
            {g.items.map((item) => (
              <li key={item.tx.id} className={onReturn ? "outstanding-row" : undefined}>
                <button type="button" className="list-row" onClick={() => onPick(item)}>
                  <span className="list-main">
                    <span className="list-name">{item.tx.content || "（内容なし）"}</span>
                    <span className="list-sub">
                      {shortDate(item.tx.date)}・立替 <Yen value={item.amount} />・返ってきた額 <Yen value={item.returned} />
                    </span>
                  </span>
                  <span className="list-amount">残り <Yen value={item.remaining} /></span>
                </button>
                {onReturn && (
                  <button type="button" className="secondary-btn small return-btn" onClick={() => onReturn(item)} aria-label={`${g.counterparty}の「${item.tx.content || "内容なし"}」が返ってきた`}>
                    返ってきた
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** 未回収の立替の一覧（資産タブ・ホームから開く画面）。明細を押すとその支出の編集を開く。「返ってきた」で返金の入力を開く（v1.4.0） */
export function OutstandingView({ version, onBack, onOpen, onReturn }: { version: number; onBack: () => void; onOpen: (tx: Transaction) => void; onReturn?: (item: OutstandingItem) => void }) {
  const [set, setSet] = useState<Transaction[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    getReimburseSet()
      .then((s) => !cancelled && setSet(s))
      .catch(() => !cancelled && setSet([]));
    return () => {
      cancelled = true;
    };
  }, [version]);
  const groups = useMemo(() => outstandingGroups(set ?? []), [set]);
  const summary = outstandingSummary(groups);
  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={onBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">未回収の立替</h1>
      </header>
      <main className="content">
        {set !== null && groups.length === 0 && (
          <section className="card">
            <p>未回収の立替はありません。</p>
          </section>
        )}
        {groups.length > 0 && (
          <>
            <p className="muted small">
              <span className="nowrap">{summary.count}件</span>
            </p>
            <OutstandingList groups={groups} onPick={(item) => onOpen(item.tx)} onReturn={onReturn} />
          </>
        )}
        <div className="fab-space" aria-hidden="true" />
      </main>
    </>
  );
}

/** 返金の入力で「返金した立替」を選ぶシート */
export function OutstandingPicker({ groups, onPick, onClose }: { groups: OutstandingGroup[]; onPick: (item: OutstandingItem) => void; onClose: () => void }) {
  return (
    <BottomSheet title="返金した立替を選ぶ" onClose={onClose}>
      {groups.length === 0 ? <p className="sheet-message">未回収の立替はありません。</p> : <OutstandingList groups={groups} onPick={onPick} />}
      <div className="sheet-actions">
        <button type="button" className="secondary-btn" onClick={onClose}>
          閉じる
        </button>
      </div>
    </BottomSheet>
  );
}
