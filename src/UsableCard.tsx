import { useState } from "react";
import { BottomSheet } from "./BottomSheet";
import type { HomeSummary } from "./budgetLogic";
import { addDays, formatMonthDayWeekday } from "./dateUtils";
import { Icon } from "./Icon";
import { formatYen } from "./money";
import type { SettingsTarget } from "./settingsTarget";

/** 期限の呼び方（月の始まりが給料日なら「給料日」、1日なら「月末」。v4.1.0） */
function deadlineWord(paydayStart: boolean): string {
  return paydayStart ? "給料日" : "月末";
}

/** 給料日（月の始まりが1日なら月末）までに使える額のカード。押すと内訳 */
export function UsableCard({ summary, paydayStart = true, onOpenSettingsTo, onAddAccount, onAdd }: { summary: HomeSummary; /** 月の始まりが給料日か（v4.1.0） */ paydayStart?: boolean; /** 生活防衛資金・給料日の数字のシートを開く（内訳の行から。v1.9.0） */ onOpenSettingsTo?: (target: SettingsTarget) => void; /** 資産を足す・明細を入れる（まだ何も無いときの案内のボタン） */ onAddAccount?: () => void; onAdd?: () => void }) {
  const [open, setOpen] = useState(false);
  const u = summary.usable;
  const hasData = summary.hasTransactions;
  const negative = u.usable < 0;
  return (
    <>
      <button type="button" className="card home-card usable-card" onClick={() => setOpen(true)} aria-label={`${deadlineWord(paydayStart)}までに使える額。内訳を見る`}>
        <span className="home-label">{deadlineWord(paydayStart)}までに使える額</span>
        {!hasData ? (
          <span className="home-hint">明細を入れると、使える額が出ます</span>
        ) : negative ? (
          <>
            <span className="home-big caution">生活防衛資金を{formatYen(-u.usable)}割り込む見込みです</span>
            <UsableSub perDay="—" days={u.days} deadline={u.deadline} paydayStart={paydayStart} />
          </>
        ) : (
          <>
            <span className="home-big">{formatYen(u.usable)}</span>
            <UsableSub perDay={formatYen(u.perDay)} days={u.days} deadline={u.deadline} paydayStart={paydayStart} />
          </>
        )}
        <span className="home-more">内訳を見る</span>
      </button>
      {open && <UsableBreakdown summary={summary} paydayStart={paydayStart} onClose={() => setOpen(false)} onOpenSettingsTo={onOpenSettingsTo} onAddAccount={onAddAccount} onAdd={onAdd} />}
    </>
  );
}

function UsableSub({ perDay, days, deadline, paydayStart }: { perDay: string; days: number; deadline: string; paydayStart: boolean }) {
  return (
    <span className="home-sub">
      <span>1日あたり {perDay}</span>
      <span>
        {paydayStart ? <>給料日まであと{days}日（{formatMonthDayWeekday(deadline)}）</> : <>月末まであと{days}日（{formatMonthDayWeekday(addDays(deadline, -1))}まで）</>}
      </span>
    </span>
  );
}

function UsableBreakdown({ summary, paydayStart, onClose, onOpenSettingsTo, onAddAccount, onAdd }: { summary: HomeSummary; paydayStart: boolean; onClose: () => void; onOpenSettingsTo?: (target: SettingsTarget) => void; onAddAccount?: () => void; onAdd?: () => void }) {
  /** 行から設定の数字のシートへ（内訳は閉じて開く） */
  const goSettings = (target: SettingsTarget) => {
    onClose();
    onOpenSettingsTo?.(target);
  };
  const u = summary.usable;
  if (summary.firstUse) {
    // 資産も明細もないときは、0円やマイナスの数字を出さない
    return (
      <BottomSheet title="使える額の内訳" onClose={onClose}>
        <p className="sheet-message">資産と明細を入れると、ここに使える額の内訳が出ます。</p>
        <div className="sheet-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>
            閉じる
          </button>
          {onAdd && (
            <button type="button" className="secondary-btn" onClick={() => { onClose(); onAdd(); }}>
              明細を入力
            </button>
          )}
          {onAddAccount && (
            <button type="button" className="primary-btn" onClick={() => { onClose(); onAddAccount(); }}>
              ＋ 資産を追加
            </button>
          )}
        </div>
      </BottomSheet>
    );
  }
  return (
    <BottomSheet title="使える額の内訳" onClose={onClose}>
      <dl className="rows breakdown">
        <div className="row">
          <dt>使える資産</dt>
          <dd>{formatYen(u.usableAssets)}</dd>
        </div>
        <div className="row">
          <dt>
            {onOpenSettingsTo ? (
              <button type="button" className="link-btn" onClick={() => goSettings({ page: "defenseFund" })}>
                − 生活防衛資金 ›
              </button>
            ) : (
              "− 生活防衛資金"
            )}
          </dt>
          <dd>{formatYen(u.defenseFund)}</dd>
        </div>
        <div className="row">
          <dt>− 目的別のお金</dt>
          <dd>{formatYen(u.reserveTotal)}</dd>
        </div>
        <div className="row">
          <dt>− 出ていく予定</dt>
          <dd>{formatYen(u.committed)}</dd>
        </div>
        {!paydayStart && (
          <div className="row">
            <dt>＋ 月末までの収入の見込み</dt>
            <dd>{formatYen(u.expectedIncome)}</dd>
          </div>
        )}
        <div className="row total">
          <dt>＝ 使える額</dt>
          <dd className={u.usable < 0 ? "caution" : undefined}>{formatYen(u.usable)}</dd>
        </div>
      </dl>
      {onOpenSettingsTo && paydayStart && (
        <ul className="list breakdown-links">
          <li>
            <button type="button" className="list-row" onClick={() => goSettings({ page: "payday" })}>
              <span className="list-main">
                <span className="list-name">給料日</span>
                <span className="list-sub">次は {formatMonthDayWeekday(u.deadline)}</span>
              </span>
              <Icon name="chevron-right" size={18} />
            </button>
          </li>
        </ul>
      )}
      <h3 className="breakdown-title">出ていく予定の中身</h3>
      {u.items.length === 0 ? (
        <p className="muted small">{paydayStart ? "給料日の前日" : "月末"}（{formatMonthDayWeekday(addDays(u.deadline, -1))}）までの予定はありません。</p>
      ) : (
        <ul className="list breakdown-list">
          {u.items.map((i, idx) => (
            <li key={`${i.date}-${i.label}-${idx}`} className="list-row static">
              <span className="list-main">
                <span className="list-name">{i.label}</span>
                <span className="list-sub">{i.kind === "planned" ? `予定出費（${i.date.slice(0, 7)}）` : i.kind === "future" ? `先の日付の支出・${formatMonthDayWeekday(i.date)}` : `繰り返しの支払い・${formatMonthDayWeekday(i.date)}`}</span>
              </span>
              <span className="list-amount">{formatYen(i.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {!paydayStart && u.incomeItems.length > 0 && (
        <>
          <h3 className="breakdown-title">収入の見込みの中身</h3>
          <ul className="list breakdown-list">
            {u.incomeItems.map((i, idx) => (
              <li key={`in-${i.date}-${i.label}-${idx}`} className="list-row static">
                <span className="list-main">
                  <span className="list-name">{i.label}</span>
                  <span className="list-sub">{i.kind === "planned" ? `予定収入（${i.date.slice(0, 7)}）` : i.kind === "future" ? `先の日付の収入・${formatMonthDayWeekday(i.date)}` : `給料・繰り返し・${formatMonthDayWeekday(i.date)}`}</span>
                </span>
                <span className="list-amount">{formatYen(i.amount)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="muted small breakdown-note">
        {paydayStart
          ? <>使える額は、次の給料日の前日までのお金です。残り{u.days}日（今日から給料日の前日まで）。出ていく予定＝その日までの繰り返しの支払い・先の日付の支出・予定出費（目的別のお金で足りない分）。先の日付の収入は、その日が来るまで足しません。</>
          : <>使える額は、月末までのお金です（設定の月の始まりが1日）。残り{u.days}日。月の途中に入る給料・予定収入も足します。{u.perDayCapped ? "ただし1日あたりは、収入の日までのお金で足りる額にしています（先に使いすぎないため）。" : ""}</>}
      </p>
      <div className="sheet-actions">
        <button type="button" className="secondary-btn" onClick={onClose}>
          閉じる
        </button>
      </div>
    </BottomSheet>
  );
}
