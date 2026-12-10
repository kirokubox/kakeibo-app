import { useContext } from "react";
import { TagDefsContext } from "./tagStore";
import { useMemo, useState } from "react";
import { InfoNote } from "./InfoNote";
import type { ReactNode } from "react";
import { AccountEditHost } from "./AccountEditHost";
import { AdjustSheet } from "./AdjustSheet";
import { backupFileName } from "./backup";
import type { EntryMode } from "./EntryView";
import { debitDueNotices, upcomingCardDebits } from "./cardDebitLogic";
import { BudgetSwitchCard, TargetCard } from "./BudgetCard";
import { backupNotice, budgetChangedTodayText, dayTypeInfo, overridesAfterPick, summarizeHome } from "./budgetLogic";
import { DayTypeSheet } from "./DayTypeSheet";
import { recalcBudget, useBudgetBundle } from "./budgetStore";
import { formatMonthDayWeekday, formatMonthJa, nowIso, todayKey } from "./dateUtils";
import { downloadTextFile } from "./fileUtils";
import type { SettingsTarget } from "./settingsTarget";
import { Fab } from "./Fab";
import { Icon } from "./Icon";
import { formatYen } from "./money";
import { OutstandingView } from "./OutstandingView";
import { ReservesView } from "./ReservesView";
import { BottomSheet } from "./BottomSheet";
import { newMove, overdueReserves, postponeReserve, usesReserves, YUTORI_ID } from "./reserveLogic";
import { yutoriNotices } from "./yutoriLogic";
import { exportBackup, newBase, saveRecord, saveStores } from "./storage";
import { SearchView } from "./SearchView";
import { estimatedTransactions } from "./recurrence";
import { outstandingGroups, outstandingSummary, returnEntryPrefill } from "./reimburseLogic";
import { cancellationChecks, isReviewDue, subscriptionMatcher } from "./subscriptionLogic";
import { prepareCardDebitOn } from "./transferLogic";
import { useToast } from "./Toast";
import { TxRow } from "./TxRow";
import { UsableCard } from "./UsableCard";
import { WelcomeCard } from "./WelcomeCard";
import type { Id, Reserve, Settings, Transaction } from "./types";
import { pendingPayrolls } from "./payrollLogic";

interface Props {
  tabBar: ReactNode;
  today: string;
  /** 保存・削除などで増える。変わったら読み直す */
  version: number;
  settings: Settings;
  onOpenSettings: () => void;
  /** 設定の中の画面を直接開く（目安の一覧・予算の決め方・給料日など。戻るとホームへ戻る。v1.9.0） */
  onOpenSettingsTo: (target: SettingsTarget) => void;
  /** 設定を保存（日の種類の付け替え。すぐ効く） */
  onSettingsChange: (next: Settings) => Promise<void>;
  onAdd: (date: string) => void;
  onEdit: (tx: Transaction) => void;
  /** 入力画面を開く（カードの引き落としの記録） */
  onOpenEntry: (mode: EntryMode) => void;
  /** 給料明細の入力を開く */
  /** 給料明細の入力。payrollId があればそのひな形で開く（v4.0.0） */
  onOpenPayroll: (payrollId?: Id) => void;
  /** 明細タブへ */
  onGoEntries: () => void;
  /** 資産タブへ（はじめに） */
  onGoAssets: () => void;
  /** 設定の分類（支出）を開く（はじめに） */
  onGoCategories: () => void;
  /** 集計タブへ（サブスク見直しのお知らせ） */
  onGoSummary: () => void;
  /** 資産タブのその資産の明細へ（引き落とし予定の行から） */
  onGoAccount: (id: Id) => void;
  onChanged: () => void;
}

type Page = "home" | "reserves" | "outstanding" | "search";

/** ホーム：今週あと◯円、給料日までに使える額、今月の予算、取り置き、お知らせ、最近の明細 */
export function HomeView({ tabBar, today, version, settings, onOpenSettings, onOpenSettingsTo, onSettingsChange, onAdd, onEdit, onOpenEntry, onOpenPayroll, onGoEntries, onGoAssets, onGoCategories, onGoSummary, onGoAccount, onChanged }: Props) {
  const [page, setPage] = useState<Page>("home");
  const [adjusting, setAdjusting] = useState<Transaction | null>(null);
  // 使う月を過ぎた取り置きの「戻す／延ばす」（v1.4.0）
  const [overdue, setOverdue] = useState<{ reserve: Reserve; balance: number } | null>(null);
  const [reserveOpenId, setReserveOpenId] = useState<Id | null>(null);
  /** 今週の棒を押した日（日の種類の付け替え。v1.5.0） */
  const [pickDay, setPickDay] = useState<string | null>(null);
  /** 資産を足す（使える額の内訳の「資産と明細を入れると」から） */
  const [addingAccount, setAddingAccount] = useState(false);
  const [toast, showToast] = useToast();
  const tagDefs = useContext(TagDefsContext);
  const { bundle, error } = useBudgetBundle(version, { settings, today });

  const summary = useMemo(() => (bundle ? summarizeHome(bundle, bundle.budgetSnapshots, settings, today) : null), [bundle, settings, today]);
  const accountNames = useMemo(() => new Map<Id, string>((bundle?.accounts ?? []).map((a) => [a.id, a.name])), [bundle]);
  const outstanding = useMemo(() => outstandingSummary(outstandingGroups(bundle?.transactions ?? [])), [bundle]);
  const recent = useMemo(
    () =>
      (bundle?.transactions ?? [])
        .filter((t) => t.deletedAt === null && t.date <= today)
        .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .slice(0, 5),
    [bundle, today],
  );
  const debits = useMemo(() => (bundle ? upcomingCardDebits(bundle, today) : []), [bundle, today]);
  const dueNotices = useMemo(() => (bundle ? debitDueNotices(bundle, today) : []), [bundle, today]);
  const estimated = useMemo(() => estimatedTransactions(bundle?.transactions ?? []), [bundle]);
  const overdueList = useMemo(() => (bundle ? overdueReserves(bundle.reserves, bundle.reserveMoves, today) : []), [bundle, today]);

  const recalc = (kind: "week" | "month") => async () => {
    try {
      await recalcBudget(kind, settings, today);
      showToast(kind === "week" ? "今週の予算を決めました" : "今月の予算を決めました");
      onChanged();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "予算を決められませんでした");
    }
  };

  /** ホームのお知らせ「バックアップ」の「保存」：設定を開かず、その場で保存する（v1.9.0） */
  const saveBackupNow = async () => {
    try {
      const { backup, settings: updated } = await exportBackup();
      downloadTextFile(backupFileName(todayKey()), JSON.stringify(backup, null, 2));
      await onSettingsChange(updated);
      showToast("バックアップを保存しました。公開される場所には置かないでください", 5000);
    } catch (e) {
      showToast(e instanceof Error ? `バックアップを保存できませんでした：${e.message}` : "バックアップを保存できませんでした");
    }
  };

  /** ゆとりの詳細へ */
  const openYutori = () => {
    setReserveOpenId(YUTORI_ID);
    setPage("reserves");
  };

  /** ゆとりのお知らせの操作：今日の日付で入れる／戻す */
  const moveYutori = (kind: "assign" | "release", amount: number, message: string) => {
    saveRecord("reserveMoves", newMove(newBase(), YUTORI_ID, kind, amount, today))
      .then(() => { showToast(message); onChanged(); })
      .catch((e) => showToast(e instanceof Error ? e.message : "保存できませんでした"));
  };

  const select = (tx: Transaction) => {
    if (tx.type === "adjustment") setAdjusting(tx);
    else onEdit(tx);
  };

  if (page === "reserves" && bundle && summary) {
    return <ReservesView bundle={bundle} today={today} usable={summary.usable.usable} manualBudget={summary.manual} initialOpenId={reserveOpenId} onBack={() => { setReserveOpenId(null); setPage("home"); }} onChanged={onChanged} showToast={showToast} />;
  }
  // ホームの右上の虫めがね（v0.19.0。本人「ホームの右上にも虫眼鏡出してほしい」）。明細タブと同じ検索
  if (page === "search") return <SearchView today={today} version={version} onBack={() => setPage("home")} onEdit={onEdit} onChanged={onChanged} />;
  if (page === "outstanding") {
    return (
      <>
        <OutstandingView version={version} onBack={() => setPage("home")} onOpen={onEdit} onReturn={(item) => onOpenEntry({ kind: "new", date: today, type: "income", prefill: returnEntryPrefill(item) })} />
        {toast}
      </>
    );
  }

  const notices: Array<{ key: string; text: string; action?: { label: string; run: () => void }; more?: { label: string; run: () => void } }> = [];
  if (summary) {
    const backup = backupNotice(settings, summary.hasTransactions, today);
    if (backup) notices.push({ key: "backup", text: backup, action: { label: "保存", run: () => void saveBackupNow() } });
    if (estimated.length > 0) notices.push({ key: "estimated", text: `見込みのままの明細 ${estimated.length}件`, action: { label: "編集", run: () => onEdit(estimated[0]) } });
    if (bundle && cancellationChecks(bundle.subscriptionReviews).some(({ item }) => !item.cancellation?.confirmedAt)) {
      notices.push({ key: "subscription-cancellation", text: "解約を確かめる", action: { label: "確かめる", run: onGoSummary } });
    }
    if (bundle && isReviewDue(bundle.subscriptionReviews, bundle.transactions, today, subscriptionMatcher(settings.recordingFields?.tags === false ? undefined : settings.subscriptionTarget, bundle.categories, tagDefs))) {
      notices.push({ key: "subscription", text: "サブスクを見直す時期です", action: { label: "見直す", run: onGoSummary } });
    }
    for (const d of dueNotices) {
      const card = bundle?.accounts.find((a) => a.id === d.cardId && a.deletedAt === null);
      if (!card || !bundle) continue;
      notices.push({
        key: `debit-${d.cardId}`,
        text: `${d.date === today ? "今日は" : `${formatMonthDayWeekday(d.date)}は`}${d.cardName}の引き落とし日です`,
        action: {
          label: "引き落としを記録",
          run: () => onOpenEntry({ kind: "new", date: d.date, transfer: prepareCardDebitOn(card, bundle.accounts.filter((a) => a.deletedAt === null), d.amount, d.date) }),
        },
      });
    }
    for (const o of overdueList) {
      notices.push({
        key: `reserve-${o.reserve.id}`,
        text: `取り置き「${o.reserve.name}」の使う月（${formatMonthJa(o.reserve.targetMonth ?? "")}）を過ぎました。残り${formatYen(o.balance)}`,
        action: { label: "戻す・延期", run: () => setOverdue(o) },
      });
    }
    if (bundle) {
      for (const n of settings.budgetMode === "none" ? [] : yutoriNotices(bundle.reserves, bundle.reserveMoves, summary.usable.usable)) {
        if (n.kind === "fill") {
          notices.push({
            key: "yutori-fill",
            text: `ゆとりが${formatYen(n.amount)}マイナスです。後から入れた明細で、週の余りが減りました`,
            action: { label: "使える額で補う", run: () => moveYutori("assign", n.amount, `${formatYen(n.amount)}を使える額から埋めました`) },
            more: { label: "詳細", run: openYutori },
          });
        } else {
          notices.push({
            key: "yutori-return",
            text: "使える額がマイナスです。ゆとりから戻しますか？",
            action: { label: "戻す", run: () => moveYutori("release", n.amount, `ゆとりから${formatYen(n.amount)}を戻しました`) },
            more: { label: "詳細", run: openYutori },
          });
        }
      }
    }
    // 給料明細のお知らせ：ひな形ごと（賞与のように支給日が別のものも。v4.0.0）。ひな形のお知らせと同じ日なら、区切りの給料の1行は出さない
    const pendingPays = bundle ? pendingPayrolls(bundle.payrolls, bundle.transactions, today) : [];
    for (const p of pendingPays) {
      notices.push({ key: `salary-${p.payrollId}`, text: `${formatMonthDayWeekday(p.date)}の${p.name}の給料明細がまだです`, action: { label: "入力", run: () => onOpenPayroll(p.payrollId) } });
    }
    if (summary.salaryPending && !pendingPays.some((p) => p.date === summary.salaryPending)) {
      notices.push({ key: "salary", text: `${formatMonthDayWeekday(summary.salaryPending)}の給料明細がまだです`, action: { label: "入力", run: () => onOpenPayroll() } });
    }
  }

  return (
    <>
      <header className="topbar">
        <h1 className="topbar-title">ホーム</h1>
        <button type="button" className="icon-btn" aria-label="検索" onClick={() => setPage("search")}>
          <Icon name="search" size={22} />
        </button>
        <button type="button" className="icon-btn" aria-label="設定" onClick={onOpenSettings}>
          <Icon name="settings" size={22} />
        </button>
      </header>
      <main className="content home-content">
        {error && (
          <p className="notice danger" role="alert">
            {error}
          </p>
        )}
        {!summary && !error && <p className="muted small">データを準備しています…</p>}
        {summary && (
          <>
            {summary.firstUse && <WelcomeCard onGoAssets={onGoAssets} onGoCategories={onGoCategories} onAdd={() => onAdd(today)} onOpenSettings={onOpenSettings} onOpenBackup={() => onOpenSettingsTo({ page: "data" })} />}
            {/* かんたん表示でも「今週あと◯円」は残す（2026-11-23 本人「残す」）。決め直しの入口だけ隠す */}
            <BudgetSwitchCard
              week={{
                week: summary.week,
                withoutBudget: settings.budgetMode === "none",
                bars: summary.week.bars,
                dayAmounts: summary.week.dayAmounts,
                dayTypeIds: summary.week.dayTypeIds,
                onPickDay: summary.week.dayTypeIds ? setPickDay : undefined,
                topCategories: summary.week.topCategories,
                figure: settings.homeMainFigure,
                today,
                hasData: summary.hasTransactions,
                onRecalc: recalc("week"),
                manual: summary.manual,
                limitText: summary.limit ? `使い切れる上限：週 ${formatYen(summary.limit.week)}` : null,
                simple: settings.simpleMode === true,
                onOpenRule: () => onOpenSettingsTo({ page: "budgetRule" }),
                changeNote: budgetChangedTodayText(settings, today),
              }}
              month={
                settings.simpleMode
                  ? null
                  : {
                      month: summary.month,
                      withoutBudget: settings.budgetMode === "none",
                      hasData: summary.hasTransactions,
                      onRecalc: recalc("month"),
                      onOpenPayroll: () => onOpenPayroll(),
                      manual: summary.manual,
                      today,
                      onOpenRule: () => onOpenSettingsTo({ page: "budgetRule" }),
                      onOpenYutori: openYutori,
                      changeNote: budgetChangedTodayText(settings, today),
                      limitText: summary.limit && summary.limit.month !== null ? `使い切れる上限：月 ${formatYen(summary.limit.month)}` : null,
                    }
              }
            />
            <TargetCard targets={summary.targets} start={summary.month.start} end={summary.month.end} onEdit={() => onOpenSettingsTo({ page: "targets" })} />
            <UsableCard summary={summary} paydayStart={settings.budgetMonthBoundary === "payday"} onOpenSettingsTo={onOpenSettingsTo} onAddAccount={() => setAddingAccount(true)} onAdd={() => onAdd(today)} />
            {!settings.simpleMode && debits.length > 0 && (
              <section className="card list-card debit-list" aria-label="引き落とし予定">
                <h2 className="list-head">
                  <span>引き落とし予定</span>
                </h2>
                <ul className="list">
                  {debits.map((d) => (
                    <li key={`${d.cardId}-${d.date}`}>
                      <button type="button" className="list-row" aria-label={`${d.cardName}の明細を開く`} onClick={() => onGoAccount(d.cardId)}>
                        <span className="list-main">
                          <span className="list-name">
                            {formatMonthDayWeekday(d.date)} {d.cardName}
                          </span>
                          <span className="list-sub">
                            {d.paymentAccountName}から{d.source === "estimate" ? "・見込み（照合していない明細の合計）" : ""}
                          </span>
                          {d.shortfall > 0 && <span className="list-sub caution">残高が {formatYen(d.shortfall)} 足りません</span>}
                        </span>
                        <span className="list-amount">{formatYen(d.amount)}</span>
                        <Icon name="chevron-right" size={18} />
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="list-intro"><InfoNote label="使える額との関係">カードで使った時点で使える額から引いているので、引き落としの日に使える額は減りません。</InfoNote></div>
              </section>
            )}

            {(!settings.simpleMode || usesReserves(bundle?.reserves ?? [], bundle?.reserveMoves ?? [])) && <button type="button" className="link-row" onClick={() => setPage("reserves")}>
              <span>取り置き</span>
              <span className="link-row-value">
                {formatYen(summary.reserveTotal)}
                <Icon name="chevron-right" size={18} />
              </span>
            </button>}
            {outstanding.count > 0 && (!settings.simpleMode || settings.recordingFields?.reimbursement === false) && (
              <button type="button" className="link-row" onClick={() => setPage("outstanding")}>
                <span>未回収の立替</span>
                <span className="link-row-value">
                  {outstanding.count}件 {formatYen(outstanding.total)}
                  <Icon name="chevron-right" size={18} />
                </span>
              </button>
            )}

            {!settings.simpleMode && notices.length > 0 && (
              <section className="notice-list" aria-label="お知らせ">
                {notices.map((n) => (
                  <div key={n.key} className="payroll-note">
                    <span>{n.text}</span>
                    {n.more && (
                      <button type="button" className="text-btn" onClick={n.more.run}>
                        {n.more.label}
                      </button>
                    )}
                    {n.action && (
                      <button type="button" className="text-btn" onClick={n.action.run}>
                        {n.action.label}
                      </button>
                    )}
                  </div>
                ))}
              </section>
            )}

            <h2 className="list-group-title">最近の明細</h2>
            {recent.length === 0 ? (
              <p className="empty-note">まだ明細はありません。右下の＋から入れられます。</p>
            ) : (
              <section className="card list-card recent-list">
                <ul className="list">
                  {recent.map((t) => (
                    <li key={t.id}>
                      <TxRow tx={t} accountNames={accountNames} categories={bundle?.categories ?? []} onSelect={select} />
                    </li>
                  ))}
                </ul>
                <div className="more-row">
                  <button type="button" className="text-btn" onClick={onGoEntries}>
                    すべて表示
                  </button>
                </div>
              </section>
            )}
          </>
        )}
        <div className="fab-space" aria-hidden="true" />
      </main>
      <Fab onClick={() => onAdd(today)} />
      {tabBar}
      {adjusting && bundle?.accounts.find((a) => a.id === adjusting.accountId) && (
        <AdjustSheet
          account={bundle.accounts.find((a) => a.id === adjusting.accountId)!}
          mode={{ kind: "edit", tx: adjusting }}
          today={today}
          showToast={showToast}
          onChanged={onChanged}
          onClose={() => setAdjusting(null)}
        />
      )}
      {pickDay && dayTypeInfo(settings, pickDay) && (
        <DayTypeSheet
          date={pickDay}
          info={dayTypeInfo(settings, pickDay)!}
          onPick={(typeId) => {
            const day = pickDay;
            onSettingsChange({ ...settings, dayTypeOverrides: overridesAfterPick(settings, day, typeId) })
              .then(() => showToast(typeId === null ? "元に戻しました" : "付け替えました"))
              .catch((e) => showToast(e instanceof Error ? e.message : "保存できませんでした"));
          }}
          onClose={() => setPickDay(null)}
          onEdit={() => {
            setPickDay(null);
            onOpenSettingsTo({ page: "budgetRule" });
          }}
        />
      )}
      {overdue && (
        <BottomSheet title={`取り置き「${overdue.reserve.name}」`} onClose={() => setOverdue(null)}>
          <p className="sheet-message">使う月（{formatMonthJa(overdue.reserve.targetMonth ?? "")}）を過ぎています。残りは{formatYen(overdue.balance)}です。</p>
          <ul className="choice-list">
            <li>
              <button type="button" className="choice" onClick={() => {
                const o = overdue;
                saveStores({ reserveMoves: [newMove(newBase(), o.reserve.id, "release", o.balance, today)], reserves: [{ ...o.reserve, closedAt: nowIso() }] })
                  .then(() => { setOverdue(null); onChanged(); showToast(`「${o.reserve.name}」の残りを使える額に戻して、閉じました`); })
                  .catch((e) => showToast(e instanceof Error ? e.message : "保存できませんでした"));
              }}>
                <span className="choice-label">残りを使える額に戻して閉じる</span>
              </button>
            </li>
            <li>
              <button type="button" className="choice" onClick={() => {
                const o = overdue;
                const next = postponeReserve(o.reserve, today);
                saveRecord("reserves", next)
                  .then(() => { setOverdue(null); onChanged(); showToast(`「${o.reserve.name}」の使う月を${formatMonthJa(next.targetMonth ?? "")}にしました`); })
                  .catch((e) => showToast(e instanceof Error ? e.message : "保存できませんでした"));
              }}>
                <span className="choice-label">来月に延期</span>
              </button>
            </li>
            <li>
              <button type="button" className="choice" onClick={() => { setReserveOpenId(overdue.reserve.id); setOverdue(null); setPage("reserves"); }}>
                <span className="choice-label">取り置きを開く（月を選び直す・一部だけ戻す）</span>
              </button>
            </li>
          </ul>
        </BottomSheet>
      )}
      {addingAccount && (
        <AccountEditHost
          accountId={null}
          onClose={(message) => {
            setAddingAccount(false);
            if (message) showToast(message);
            onChanged();
          }}
        />
      )}
      {toast}
    </>
  );
}
