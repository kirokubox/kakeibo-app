import { useMemo, useState } from "react";
import { AccountEditHost } from "./AccountEditHost";
import type { EntryMode } from "./EntryView";
import type { ReactNode } from "react";
import { calcUsable, isFirstUse, isManualBudget } from "./budgetLogic";
import { useBudgetBundle } from "./budgetStore";
import { Fab } from "./Fab";
import { Icon } from "./Icon";
import { BottomSheet } from "./BottomSheet";
import { formatYen } from "./money";
import { outlookRow } from "./outlookRows";
import { Yen } from "./Yen";
import { OUTLOOK_LENGTHS, buildOutlook, firstOutlookWarning, summarizeOutlook } from "./outlookLogic";
import type { Outlook, OutlookColumn, OutlookMonths } from "./outlookLogic";
import type { CommittedItem } from "./budgetLogic";
import { formatMonthDayWeekday, formatMonthJa } from "./dateUtils";
import { PlannedIncomeView } from "./PlannedIncomeView";
import { PlannedView } from "./PlannedView";
import { PREF_OUTLOOK_MONTHS, readPref, writePref } from "./localPrefs";
import { RESERVE_INTRO, ReserveRows, ReservesView } from "./ReservesView";
import { plannedNotesByReserve } from "./plannedLogic";
import { ReserveEditor } from "./ReserveEditor";
import { reserveBalances, splitReserves, totalReserveBalance } from "./reserveLogic";
import { useToast } from "./Toast";
import type { Id, Settings } from "./types";

interface Props {
  tabBar: ReactNode;
  today: string;
  version: number;
  settings: Settings;
  onOpenSettings: () => void;
  onAdd: (date: string) => void;
  /** 予定出費の「払った」から、内容を入れた入力画面を開く（v1.2.0） */
  onOpenEntry: (mode: EntryMode) => void;
  onChanged: () => void;
}

function readMonths(): OutlookMonths {
  const v = readPref(PREF_OUTLOOK_MONTHS);
  return v === "6" ? 6 : v === "12" ? 12 : 3;
}

/** 金額の符号つき表示：＋12,000円 / −3,000円 */
function signed(n: number): string {
  return `${n > 0 ? "＋" : ""}${formatYen(n)}`;
}

/** 見通しタブ：月の始まりごとの3か月〜1年の表（期首・収入・出費・期末）、予定出費、取り置き */
export function OutlookView({ tabBar, today, version, settings, onOpenSettings, onAdd, onOpenEntry, onChanged }: Props) {
  const [months, setMonths] = useState<OutlookMonths>(readMonths);
  const [page, setPage] = useState<{ openId: Id | null; adding: boolean } | null>(null);
  const [addingReserve, setAddingReserve] = useState(false);
  /** 資産を足す（「資産と明細を入れると」の案内のボタンから） */
  const [addingAccount, setAddingAccount] = useState(false);
  const [toast, showToast] = useToast();
  const { bundle, error, reload } = useBudgetBundle(version);

  const changed = () => {
    reload();
    onChanged();
  };

  const firstUse = bundle ? isFirstUse(bundle) : false;
  const outlook = useMemo(() => (bundle && !isFirstUse(bundle) ? buildOutlook(bundle, settings, today, months) : null), [bundle, settings, today, months]);
  const summary = useMemo(() => (outlook ? summarizeOutlook(outlook.columns) : null), [outlook]);
  const plannedNotes = useMemo(() => plannedNotesByReserve(bundle?.plannedExpenses ?? []), [bundle]);
  const usableNow = useMemo(() => (bundle ? calcUsable(bundle, settings, today).usable : null), [bundle, settings, today]);
  const balances = useMemo(() => reserveBalances(bundle?.reserveMoves ?? []), [bundle]);
  const reserveSplit = useMemo(() => splitReserves(bundle?.reserves ?? []), [bundle]);

  if (page && bundle) {
    return (
      <ReservesView
        bundle={bundle}
        today={today}
        usable={usableNow}
        manualBudget={isManualBudget(settings)}
        initialOpenId={page.openId}
        initialAdding={page.adding}
        onBack={() => setPage(null)}
        onChanged={changed}
        showToast={showToast}
      />
    );
  }

  const changeMonths = (m: OutlookMonths) => {
    setMonths(m);
    writePref(PREF_OUTLOOK_MONTHS, String(m));
  };

  return (
    <>
      <header className="topbar">
        <h1 className="topbar-title">見通し</h1>
        <button type="button" className="icon-btn" aria-label="設定" onClick={onOpenSettings}>
          <Icon name="settings" size={22} />
        </button>
      </header>
      <main className="content outlook-content">
        {error && (
          <p className="notice danger" role="alert">
            {error}
          </p>
        )}
        <div className="segmented" role="group" aria-label="見通しの長さ">
          {OUTLOOK_LENGTHS.map((m) => (
            <button key={m} type="button" className={`seg${months === m ? " on" : ""}`} aria-pressed={months === m} onClick={() => changeMonths(m)}>
              {m === 12 ? "1年" : `${m}か月`}
            </button>
          ))}
        </div>

        {firstUse && (
          <section className="card outlook-card" aria-label="期間ごとの見通し">
            <p className="empty-note small">資産と明細を入れると、先の見通しが出ます。</p>
            <div className="actions">
              <button type="button" className="secondary-btn" onClick={() => onAdd(today)}>
                明細を入力
              </button>
              <button type="button" className="primary-btn" onClick={() => setAddingAccount(true)}>
                ＋ 資産を追加
              </button>
            </div>
          </section>
        )}

        {outlook && summary && (
          <section className="card outlook-summary" aria-label="見通しのまとめ">
            <details>
              <summary className={summary.belowCount ? "caution" : ""}>{headline(outlook)}</summary>
              <h2 className="outlook-summary-title">{months === 12 ? "1年" : `${months}か月`}のまとめ</h2>
              <dl className="rows">
                <div className="row">
                  <dt>収入 − 出費の合計</dt>
                  <dd className={summary.net < 0 ? "caution" : undefined}>{signed(summary.net)}</dd>
                </div>
                {summary.lowest && (
                  <div className="row">
                    <dt>{rangeLabel(outlook, summary.lowest)} が一番低い</dt>
                    <dd className={summary.lowest.closing < settings.defenseFund ? "caution" : undefined}><Yen value={summary.lowest.closing} /></dd>
                  </div>
                )}
                <div className="row">
                  <dt>生活防衛資金を下回る区切り</dt>
                  <dd className={summary.belowCount > 0 ? "caution" : undefined}>{summary.belowCount}個</dd>
                </div>
              </dl>
            </details>
          </section>
        )}

        {outlook && (
          <section className="card outlook-card" aria-label="期間ごとの見通し">
            {usableNow !== null && outlook.columns.length > 0 && (
              <p className="field-hint outlook-open-note">
                期首には取り置き{formatYen(outlook.reserveTotal)}を含みます。ホームの使える額は{formatYen(usableNow)}です。
              </p>
            )}
            <OutlookTable outlook={outlook} />
          </section>
        )}

        {bundle && <PlannedView bundle={bundle} today={today} usable={usableNow} onChanged={changed} showToast={showToast} onPay={(p) => onOpenEntry({ kind: "new", date: today, type: "expense", prefill: { content: p.name, amount: p.amount, ...(p.reserveId ? { reserveId: p.reserveId } : {}) }, plannedId: p.id })} />}
        {bundle && <PlannedIncomeView bundle={bundle} today={today} onChanged={changed} showToast={showToast} />}

        {bundle && (
          <section className="card list-card outlook-section" aria-label="取り置き">
            <h2 className="list-head">
              <span>取り置き（合計 <Yen value={totalReserveBalance(bundle.reserves, bundle.reserveMoves)} />）</span>
              <button type="button" className="text-btn" onClick={() => setAddingReserve(true)}>
                追加
              </button>
            </h2>
            <p className="field-hint list-intro">{RESERVE_INTRO}</p>
            {reserveSplit.open.length === 0 ? (
              <p className="empty-note small">取り置きはまだありません。先の出費のために、使える額から外しておくお金です。</p>
            ) : (
              <ReserveRows reserves={reserveSplit.open} balances={balances} plannedNotes={plannedNotes} today={today} onOpen={(id) => setPage({ openId: id, adding: false })} />
            )}
            {(reserveSplit.closed.length > 0 || reserveSplit.open.length > 0) && (
              <div className="more-row">
                <button type="button" className="text-btn" onClick={() => setPage({ openId: null, adding: false })}>
                  取り置きの一覧を開く
                </button>
              </div>
            )}
          </section>
        )}
        <div className="fab-space" aria-hidden="true" />
      </main>
      <Fab onClick={() => onAdd(today)} />
      {tabBar}
      {addingReserve && bundle && (
        <ReserveEditor
          reserve={null}
          reserves={bundle.reserves}
          showToast={showToast}
          onDone={() => {
            setAddingReserve(false);
            changed();
          }}
          onClose={() => setAddingReserve(false)}
        />
      )}
      {addingAccount && (
        <AccountEditHost
          accountId={null}
          onClose={(message) => {
            setAddingAccount(false);
            if (message) showToast(message);
            changed();
          }}
        />
      )}
      {toast}
    </>
  );
}

/** 内訳のシートの1行：名前・金額・出どころの1行。中身があれば押すと一覧が開く */
function SourceRow({ label, value, source, items, sign = "" }: { label: string; value: number | null; source: string; items?: Array<{ key: string; label: string; sub: string; amount: number }>; sign?: string }) {
  const [open, setOpen] = useState(false);
  const has = !!items && items.length > 0;
  const head = (
    <>
      <span className="outlook-src-head">
        <span>{sign}{label}</span>
        <span>{value === null ? "—" : <Yen value={value} />}</span>
      </span>
      <span className="outlook-src-note">{source}{has ? (open ? "　たたむ" : "　中身 ›") : ""}</span>
    </>
  );
  return (
    <li className="outlook-src">
      {has ? <button type="button" className="outlook-src-btn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{head}</button> : <div className="outlook-src-btn static">{head}</div>}
      {has && open && (
        <ul className="list breakdown-list">
          {items!.map((it) => (
            <li key={it.key} className="list-row static">
              <span className="list-main">
                <span className="list-name">{it.label}</span>
                <span className="list-sub wrap">{it.sub}</span>
              </span>
              <span className="list-amount">{formatYen(it.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

const ITEM_KIND: Record<string, string> = { recurring: "繰り返し", future: "先の日付の明細", planned: "予定" };

function outlookDate(day: string, reference: string): string {
  const year = day.slice(0, 4) === reference.slice(0, 4) ? "" : day.slice(0, 4) + "年";
  return year + Number(day.slice(5, 7)) + "月" + Number(day.slice(8)) + "日";
}

function rangeLabel(o: Outlook, c: Pick<OutlookColumn, "start" | "end">): string {
  const start = c.start < o.today ? o.today : c.start;
  return outlookDate(start, o.today) + "〜" + outlookDate(c.end, start);
}

function headline(o: Outlook): string {
  const { columns, today, defenseFund } = o;
  const warning = firstOutlookWarning(columns);
  if (warning) {
    const message = warning.closing < 0
      ? formatYen(-warning.closing) + "足りない見込み"
      : "生活防衛資金を" + formatYen(defenseFund - warning.closing) + "下回る見込み";
    return outlookDate(warning.end, today) + "に" + message;
  }
  if (!o.variable.weeks) return "普段の出費の見込みはまだ含まれていません";
  if (o.variable.weeks < 4) return "変動費の記録はまだ" + o.variable.weeks + "週間分です";
  if (!o.fixedPeriods) return "固定費は登録済みの分だけ含めています";
  const lowest = columns.reduce((a, b) => a.closing <= b.closing ? a : b);
  return "期末の残高が最も少ないのは" + outlookDate(lowest.end, today) + "の" + formatYen(lowest.closing);
}

function OutlookTable({ outlook }: { outlook: Outlook }) {
  const { columns } = outlook;
  const [selected, setSelected] = useState<OutlookColumn | null>(null);
  const items = (list: readonly CommittedItem[], prefix: string) => list.map((it, n) => ({ key: `${prefix}${n}`, label: it.label, sub: `${ITEM_KIND[it.kind] ?? ""}・${formatMonthDayWeekday(it.date)}`, amount: it.amount }));
  const count = (list: readonly CommittedItem[], kind: string) => list.filter((it) => it.kind === kind).length;
  const v = outlook.variable;
  const periods = outlook.fixedPeriods;
  return (
    <>
      <div className="outlook-grid-scroll">
      <table className="outlook-table">
        <thead><tr><th scope="col">期首</th><th scope="col">収入</th><th scope="col">出費</th><th scope="col">期末</th></tr></thead>
          {columns.map((c, i) => {
            const row = outlookRow(c);
            return <tbody key={c.start} className="outlook-clickable">
              <tr><th colSpan={4} scope="rowgroup"><button type="button" className="outlook-period" onClick={() => setSelected(c)}>{rangeLabel(outlook, c)}{i === 0 && <span>　今日から</span>}{c.belowFund && <span className="caution">　生活防衛資金より下</span>}　›</button></th></tr>
              <tr onClick={() => setSelected(c)}>
                {[row.open, row.income, row.expense, row.close].map((value, index) => {
                  const digits = String(Math.abs(value)).length;
                  const size = digits + (value < 0 ? 2 : 0);
                  return <td key={index} className={index === 3 && c.belowFund ? "caution" : undefined}>
                    <span className={size >= 9 ? "amount-long" : size >= 7 ? "amount-wide" : undefined}><Yen value={value} /></span>
                  </td>;
                })}
              </tr>
            </tbody>;
          })}
      </table>
      </div>
      {selected && (() => {
        const c = selected;
        const first = c === columns[0];
        const payrollNames = [...new Set(c.payrollItems.map((it) => it.label))];
        const incomeParts = [
          payrollNames.length > 0 ? `給料明細「${payrollNames.join("」「")}」の手取り` : "",
          c.plannedIncomeItems.length > 0 ? `予定収入${c.plannedIncomeItems.length}件` : "",
          count(c.otherIncomeItems, "recurring") > 0 ? `収入の繰り返し${count(c.otherIncomeItems, "recurring")}件` : "",
          count(c.otherIncomeItems, "future") > 0 ? `先の日付の収入${count(c.otherIncomeItems, "future")}件` : "",
          c.reimbIncome > 0 ? "まだ返ってこない立替" : "",
        ].filter(Boolean);
        const incomeItems = [
          ...items(c.payrollItems, "p").map((it) => ({ ...it, sub: it.sub.replace("繰り返し", "給料明細") })),
          ...items(c.otherIncomeItems, "o"),
          ...c.plannedIncomeItems.map((p) => ({ key: `i${p.id}`, label: p.name, sub: `予定収入（${formatMonthJa(p.month)}）`, amount: p.amount })),
          ...(c.reimbIncome > 0 ? [{ key: "reimb", label: "まだ返ってこない立替", sub: "前の区切りから今日までの立替", amount: c.reimbIncome }] : []),
        ];
        const fixedRec = count(c.fixedItems, "recurring");
        const fixedFut = count(c.fixedItems, "future");
        const varRec = count(c.variableItems, "recurring");
        const varFut = count(c.variableItems, "future");
        return (
          <BottomSheet title={rangeLabel(outlook, c)} onClose={() => setSelected(null)}>
            <ul className="outlook-src-list">
              <SourceRow label="期首" value={c.openAssets} source={first ? "今日の使える資産（資産タブの一番上と同じ。取り置きの分も含む）" : "前の区切りの期末"} />
              <SourceRow sign="＋" label="収入" value={c.income} source={incomeParts.length > 0 ? incomeParts.join("・") : "この区切りに入る見込みの収入はありません"} items={incomeItems} />
              {first && outlook.excludedReimb > 0 && <li className="field-hint">前の期間より古い立替の未回収分{formatYen(outlook.excludedReimb)}は収入に含めていません。</li>}
              <SourceRow sign="−" label="固定費" value={c.fixed} source={[fixedRec > 0 ? `繰り返し${fixedRec}件` : "", fixedFut > 0 ? `先の日付の明細${fixedFut}件` : "", periods ? `見込み ${formatYen(c.fixedEstimate)}` : "完了した期間がないため登録分のみ"].filter(Boolean).join("・")} items={[
                ...items(c.fixedItems, "f"),
                ...c.fixedBreakdown.map(b => ({
                  key: "estimate-" + b.id, label: b.label + "の見込み",
                  sub: `過去${periods}期間の中央値 ${formatYen(b.monthly)}から支払済み・登録済み ${formatYen(b.covered)}を差し引いた分`,
                  amount: b.amount,
                })),
              ]} />
              <SourceRow sign="−" label="変動費" value={c.variable} source={c.variableEstimate === null ? `普段の支出はまだ見込んでいません${varRec + varFut > 0 ? `・繰り返しと先の日付の明細${varRec + varFut}件` : ""}` : `記録のある${v.weeks}週の中央値 ${formatYen(v.perWeek)}/週 ÷7 × ${c.days}日${varRec + varFut > 0 ? `・繰り返しと先の日付の明細${varRec + varFut}件` : ""}`} items={[
                ...(c.variableEstimate === null ? [] : [
                  { key: "estimate", label: "変動費の見込み", sub: `過去${v.weeks}週の実績合計：日々の支出 ${formatYen(v.daily)}、取り置き払い ${formatYen(v.fromReserve)}`, amount: c.variableEstimate },
                ]),
                ...items(c.variableItems, "v"),
              ]} />
              {v.skipped > 0 && <li className="field-hint">明細なし・繰り返しのみの週（計{v.skipped}週）は除いています。</li>}
              <SourceRow sign="−" label="特別費" value={c.special} source={c.specialItems.length > 0 ? `予定出費${c.specialItems.length}件（取り置きと結んでいても全額）` : "この区切りの予定出費はありません"} items={c.specialItems.map((p, n) => ({ key: `s${n}`, label: p.planned.name, sub: `予定出費（${formatMonthJa(p.planned.month)}）`, amount: p.planned.amount }))} />
              <SourceRow sign="＝" label="期末" value={c.closing} source={c.belowFund ? `生活防衛資金 ${formatYen(outlook.defenseFund)} を下回る見込みです` : "期首＋収入−固定費−変動費−特別費"} />
            </ul>
            <div className="sheet-actions"><button type="button" className="primary-btn" onClick={() => setSelected(null)}>閉じる</button></div>
          </BottomSheet>
        );
      })()}
    </>
  );
}
