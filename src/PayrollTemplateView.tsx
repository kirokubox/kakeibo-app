import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountPanel } from "./AccountPanel";
import { SHIFT_LABELS } from "./accountLogic";
import { BottomSheet, ChoiceSheet, ConfirmSheet, SheetClose } from "./BottomSheet";
import { categoryNames, selectableAccounts } from "./entryLogic";
import { Icon } from "./Icon";
import { KebabMenu } from "./KebabMenu";
import { formatYen } from "./money";
import { NumberSheet } from "./NumberSheet";
import { PayrollLineRow, TakeHome, TargetPanel } from "./PayrollParts";
import { PREF_PAYROLL_INTRO, readPref, writePref } from "./localPrefs";
import {
  PAYROLL_KINDS,
  PAYROLL_KIND_LABELS,
  SETTLEMENT_NOTE,
  addLineLabel,
  blankLine,
  decideLineMonths,
  lineMonthsText,
  blankPayroll,
  moveLine,
  normalizePayMonths,
  paydayDiffMessage,
  paydayDiffers,
  payScheduleText,
  payrollTotals,
  settingsFollowingPayroll,
  validatePayroll,
  withPaydayDiffOk,
} from "./payrollLogic";
import { payrollForecast } from "./scheduleLogic";
import { getAll, newBase, newId, saveRecord, softDelete } from "./storage";
import { useToast } from "./Toast";
import type { ShowToast } from "./Toast";
import type { Account, Category, HolidayShift, Id, Payroll, PayrollLine, Settings } from "./types";
import { TEXT_MAX } from "./textLimits";

interface Props {
  settings: Settings;
  today: string;
  onBack: () => void;
  /** 「この月を入れる」 */
  onEnterMonth: (payrollId: Id) => void;
  /** 設定を保存する（「区切りもこの日にする」） */
  onSettingsChange: (next: Settings) => Promise<void>;
  /** 外から直接開くとき：そのひな形の編集（payrollId）／新しいひな形（newTemplate）。閉じる・保存すると onBack で元の画面へ戻る（v1.9.0） */
  initialPayrollId?: Id | null;
  initialNew?: boolean;
  /** 直接開いたときの知らせの出し先（元の画面へ戻ったあとも見えるように） */
  notify?: ShowToast;
}

const SHIFT_OPTIONS = (["before", "after", "none"] as const).map((value) => ({ value, label: SHIFT_LABELS[value] }));

function dayText(day: number): string {
  return day >= 31 ? "末日" : `${day}日`;
}

function monthsText(months: readonly number[] | undefined): string {
  return months && months.length > 0 ? `毎年 ${months.map((m) => `${m}月`).join("・")}` : "毎月";
}

/** 設定の「給料明細」：ひな形の一覧と、ひな形の編集 */
export function PayrollTemplateView({ settings, today, onBack, onEnterMonth, onSettingsChange, initialPayrollId = null, initialNew = false, notify }: Props) {
  const [payrolls, setPayrolls] = useState<Payroll[] | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [editing, setEditing] = useState<{ payroll: Payroll; isNew: boolean } | null>(null);
  const [loadError, setLoadError] = useState("");
  const [toast, showToast] = useToast();

  const load = useCallback(async () => {
    try {
      const [p, a, c] = await Promise.all([getAll("payrolls"), getAll("accounts"), getAll("categories")]);
      setPayrolls(p);
      setAccounts(a);
      setCategories(c);
      setLoadError("");
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "データを開けませんでした");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 外から直接開く：読み込んだところで、そのひな形の編集（無ければ新しいひな形）を開く
  const direct = initialPayrollId !== null || initialNew;
  const pendingDirect = useRef(direct);
  useEffect(() => {
    if (!pendingDirect.current || payrolls === null) return;
    pendingDirect.current = false;
    const found = initialPayrollId ? payrolls.find((x) => x.id === initialPayrollId && x.deletedAt === null) : undefined;
    if (found) setEditing({ payroll: found, isNew: false });
    else if (initialNew) setEditing({ payroll: blankPayroll(newBase(), settings.payday, settings.paydayHolidayShift), isNew: true });
    else onBack();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payrolls]);

  const active = useMemo(() => (payrolls ?? []).filter((p) => p.deletedAt === null).sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [payrolls]);

  if (pendingDirect.current && !editing) return <p className="muted pad">読み込んでいます…</p>;

  if (editing) {
    return (
      <>
        <PayrollEditor
          payroll={editing.payroll}
          isNew={editing.isNew}
          accounts={accounts}
          categories={categories}
          settings={settings}
          onSettingsChange={onSettingsChange}
          showToast={notify ?? showToast}
          onBack={() => {
            setEditing(null);
            if (direct) onBack();
          }}
          onDone={(message) => {
            setEditing(null);
            (notify ?? showToast)(message);
            void load();
            if (direct) onBack();
          }}
        />
        {toast}
      </>
    );
  }

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={onBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">給料明細</h1>
        <button
          type="button"
          className="text-btn"
          onClick={() => setEditing({ payroll: blankPayroll(newBase(), settings.payday, settings.paydayHolidayShift), isNew: true })}
        >
          追加
        </button>
      </header>
      <main className="content">
        {loadError && (
          <p className="notice danger" role="alert">
            {loadError}
          </p>
        )}
        {payrolls === null && !loadError && <p className="muted">読み込んでいます…</p>}
        {payrolls !== null && active.length === 0 && (
          <section className="card">
            <p>給料明細のひな形はまだありません。右上の「追加」で、支給・控除・天引きで払う後払いの行を組みます。毎月の明細は、ひな形から金額だけ直して入れます。</p>
          </section>
        )}
        {active.length > 0 && (
          <section className="card list-card">
            <ul className="list">
              {active.map((p) => {
                const forecast = payrollForecast(p, today.slice(0, 7));
                return (
                  <li key={p.id}>
                    <button type="button" className="list-row" onClick={() => setEditing({ payroll: p, isNew: false })}>
                      <span className="list-main">
                        <span className="list-name">{p.name}</span>
                        <span className="list-sub">
                          入金：{accounts.find((a) => a.id === p.accountId)?.name ?? "資産不明"}・{payScheduleText(p)}
                        </span>
                        <span className="list-sub">手取りの見込み（前回の金額） {formatYen(forecast.takeHome)}</span>
                      </span>
                      <Icon name="chevron-right" size={18} />
                    </button>
                    <div className="payroll-add">
                      <button type="button" className="secondary-btn" onClick={() => onEnterMonth(p.id)}>
                        この月を入れる
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        <p className="muted small">給料明細は自動では作りません。明細が届いたら「この月を入れる」で、金額を直して保存します。</p>
      </main>
    </>
  );
}

interface EditorProps {
  payroll: Payroll;
  isNew: boolean;
  accounts: Account[];
  categories: Category[];
  settings: Settings;
  onSettingsChange: (next: Settings) => Promise<void>;
  showToast: (text: string) => void;
  onBack: () => void;
  onDone: (message: string) => void;
}

type Panel = { type: "account" } | { type: "line"; lineId: Id } | null;
type Sheet = null | "months" | "day" | "shift" | "delete" | "discard" | "paydayDiff";

function PayrollEditor({ payroll: initial, isNew, accounts, categories, settings, onSettingsChange, showToast, onBack, onDone }: EditorProps) {
  const [p, setP] = useState<Payroll>(initial);
  const [panel, setPanel] = useState<Panel>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [saving, setSaving] = useState(false);
  /** 保存したあと、設定の給料日と違うとき：保存したひな形（「区切りもこの日にする」「このままにする」を聞く） */
  const [diffAsk, setDiffAsk] = useState<Payroll | null>(null);
  /** 行ごとの「入る月」を選んでいる行 */
  const [lineMonthsId, setLineMonthsId] = useState<Id | null>(null);
  const [initialJson] = useState(() => JSON.stringify(initial));
  const dirty = JSON.stringify(p) !== initialJson;
  /** 閉じるときに聞くのは、文字や金額を打ったときだけ（名前・行の名前・金額が変わった）。日付・口座・種類を選んだだけなら聞かない */
  const typedKey = (x: Payroll) => JSON.stringify([x.name, x.lines.map((l) => [l.label, l.amount])]);
  const [initialTyped] = useState(() => typedKey(initial));
  const typed = typedKey(p) !== initialTyped;
  /** はじめて開いたときだけ出す短い説明（「わかった」で閉じて、二度と出さない。localStorage が使えなくても動く） */
  const [intro, setIntro] = useState(() => readPref(PREF_PAYROLL_INTRO) !== "1");

  const patchLine = (lineId: Id, patch: Partial<PayrollLine>) => setP((cur) => ({ ...cur, lines: cur.lines.map((l) => (l.lineId === lineId ? ({ ...l, ...patch } as PayrollLine) : l)) }));

  const addLine = (kind: PayrollLine["kind"]) => {
    const line = blankLine(kind, newId());
    setP((cur) => ({ ...cur, lines: [...cur.lines, line] }));
    setPanel({ type: "line", lineId: line.lineId });
  };

  const move = (lineId: Id, direction: "up" | "down") => {
    const next = moveLine(p.lines, lineId, direction);
    if (next) setP({ ...p, lines: next });
  };

  const accountName = (id: Id) => accounts.find((a) => a.id === id)?.name ?? "";
  const targetName = (l: PayrollLine) => {
    if (l.kind === "settlement") return accountName(l.accountId);
    const n = categoryNames(categories, l.categoryId || null);
    return n ? (n.child ? `${n.parent}＞${n.child}` : n.parent) : "";
  };

  const save = async () => {
    if (saving) return;
    const problem = validatePayroll(p);
    if (problem) {
      showToast(problem);
      return;
    }
    // ひな形の金額を直した行は、前回の金額（次の月の初期値）を捨てて、直した金額を使う
    const lastAmounts: Record<string, number> = {};
    for (const l of p.lines) {
      const before = initial.lines.find((x) => x.lineId === l.lineId);
      const last = p.lastAmounts?.[l.lineId];
      if (last !== undefined && before && before.amount === l.amount) lastAmounts[l.lineId] = last;
    }
    const record: Payroll = {
      ...p,
      name: p.name.trim(),
      lines: p.lines.map((l) => {
        const line = { ...l, label: l.label.trim() };
        // 入る月：12か月すべて・空は「毎月」なので保存しない
        const lm = normalizePayMonths(l.months);
        if (lm) line.months = lm;
        else delete line.months;
        return line;
      }),
    };
    const months = normalizePayMonths(p.months);
    if (months) record.months = months;
    else delete record.months;
    if (Object.keys(lastAmounts).length > 0) record.lastAmounts = lastAmounts;
    else delete record.lastAmounts;
    setSaving(true);
    try {
      await saveRecord("payrolls", record);
      // 設定の給料日（予算の区切り）と違う支給日で保存したときは、区切りも合わせるか聞く
      if (paydayDiffers(record, settings)) {
        setDiffAsk(record);
        setSheet("paydayDiff");
        setSaving(false);
        return;
      }
      onDone(isNew ? "給料明細のひな形を追加しました" : "給料明細のひな形を保存しました");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
      setSaving(false);
    }
  };

  const savedMessage = isNew ? "給料明細のひな形を追加しました" : "給料明細のひな形を保存しました";

  /** 「区切りもこの日にする」：設定の給料日と休日ならを、このひな形に合わせる */
  const followPayday = async () => {
    if (!diffAsk || saving) return;
    setSaving(true);
    try {
      await onSettingsChange(settingsFollowingPayroll(settings, diffAsk));
      onDone(`${savedMessage}。予算の区切りの給料日も${diffAsk.day >= 31 ? "末日" : `毎月${diffAsk.day}日`}にしました`);
    } catch (e) {
      setSaving(false);
      showToast(e instanceof Error ? e.message : "設定を保存できませんでした");
    }
  };

  /** 「このままにする」：このひな形には次から聞かない（副業など、違って当然の場合） */
  const keepPayday = async () => {
    if (!diffAsk || saving) return;
    setSaving(true);
    try {
      await saveRecord("payrolls", withPaydayDiffOk(diffAsk));
      onDone(savedMessage);
    } catch (e) {
      setSaving(false);
      showToast(e instanceof Error ? e.message : "保存できませんでした");
    }
  };

  const remove = async () => {
    setSaving(true);
    try {
      await softDelete("payrolls", p.id);
      onDone("給料明細のひな形を削除しました（入れ済みの明細は残っています）");
    } catch (e) {
      setSheet(null);
      setSaving(false);
      showToast(e instanceof Error ? e.message : "削除できませんでした");
    }
  };

  const totals = payrollTotals(p.lines);
  const panelLine = panel?.type === "line" ? p.lines.find((l) => l.lineId === panel.lineId) : undefined;

  return (
    <div className="payroll-screen">
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={() => (dirty && typed ? setSheet("discard") : onBack())}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">{isNew ? "給料明細のひな形を追加" : "給料明細のひな形"}</h1>
        {!isNew && <KebabMenu items={[{ label: "削除", onSelect: () => setSheet("delete"), danger: true }]} />}
      </header>
      <main className="payroll-body">
        {intro && (
          <section className="card payroll-intro" aria-label="給料明細の説明">
            <ul className="intro-list">
              <li>
                <strong>支給</strong>＝もらう額（基本給・手当など）
              </li>
              <li>
                <strong>控除</strong>＝税金・保険など、引かれる額
              </li>
              <li>
                <strong>天引きで払う後払い</strong>＝社員証など、給料から引かれて払う分
              </li>
            </ul>
            <p className="field-hint">支給 − 控除 − 天引きで払う後払い ＝ 手取り。手取りは画面の下に出ます。</p>
            <p className="field-hint">賞与は、別のひな形（例：賞与）を作り、「支給する月」を毎年（例：6月と12月）にします。見通しに手取りの見込みが自動で入ります。</p>
            <div className="actions">
              <button
                type="button"
                className="secondary-btn"
                onClick={() => {
                  writePref(PREF_PAYROLL_INTRO, "1");
                  setIntro(false);
                }}
              >
                閉じる
              </button>
            </div>
          </section>
        )}
        <section className="card form">
          <label className="field">
            <span className="field-label">名前（明細の内容に入ります。例：テスト商事）</span>
            <input maxLength={TEXT_MAX.name} className="text-input" type="text" autoComplete="off" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} />
          </label>
          <div className="field">
            <span className="field-label">入金する資産</span>
            <button type="button" className="select-btn" onClick={() => setPanel({ type: "account" })}>
              <span>{accountName(p.accountId) || <span className="entry-ph">選んでください</span>}</span>
              <Icon name="chevron-right" size={18} />
            </button>
          </div>
          <div className="field">
            <span className="field-label">支給する月</span>
            <button type="button" className="select-btn" onClick={() => setSheet("months")}>
              <span>{monthsText(p.months)}</span>
              <Icon name="chevron-right" size={18} />
            </button>
          </div>
          <div className="field">
            <span className="field-label">支給日</span>
            <button type="button" className="select-btn" onClick={() => setSheet("day")}>
              <span>{dayText(p.day)}</span>
              <Icon name="chevron-right" size={18} />
            </button>
          </div>
          <div className="field">
            <span className="field-label">休日なら</span>
            <button type="button" className="select-btn" onClick={() => setSheet("shift")}>
              <span>{SHIFT_LABELS[p.holidayShift]}</span>
              <Icon name="chevron-right" size={18} />
            </button>
          </div>
        </section>

        {PAYROLL_KINDS.map((kind) => {
          const lines = p.lines.filter((l) => l.kind === kind);
          return (
            <section key={kind} className="card list-card payroll-section">
              <h2>{kind === "settlement" ? "天引きで払う後払いの行（社員証など）" : `${PAYROLL_KIND_LABELS[kind]}の行`}</h2>
              {kind === "settlement" && <p className="field-hint list-intro">{SETTLEMENT_NOTE}</p>}
              {lines.length > 0 && (
                <ul className="list">
                  {lines.map((l) => (
                    <PayrollLineRow
                      key={l.lineId}
                      kind={l.kind}
                      targetName={targetName(l)}
                      label={l.label}
                      amount={l.amount}
                      extra={
                        <>
                          <button type="button" className="line-months-btn" onClick={() => setLineMonthsId(l.lineId)}>
                            <span>入る月　{lineMonthsText(l.months, p.months)}</span>
                            <Icon name="chevron-right" size={18} />
                          </button>
                          {l.kind !== "settlement" && (
                            <label className="check-row small">
                              <input type="checkbox" checked={l.variable === true} onChange={(e) => patchLine(l.lineId, { variable: e.target.checked ? true : undefined })} />
                              <span>毎回変わる（残業代・休日出勤など。見通しの手取りから除く）</span>
                            </label>
                          )}
                        </>
                      }
                      trailing={
                        <span className="move-btns">
                          <button type="button" className="icon-btn small" aria-label="上へ" disabled={moveLine(p.lines, l.lineId, "up") === null} onClick={() => move(l.lineId, "up")}>
                            <Icon name="arrow-up" size={18} />
                          </button>
                          <button type="button" className="icon-btn small" aria-label="下へ" disabled={moveLine(p.lines, l.lineId, "down") === null} onClick={() => move(l.lineId, "down")}>
                            <Icon name="arrow-down" size={18} />
                          </button>
                          <button type="button" className="icon-btn small" aria-label="この行を消す" onClick={() => setP({ ...p, lines: p.lines.filter((x) => x.lineId !== l.lineId) })}>
                            <Icon name="trash" size={18} />
                          </button>
                        </span>
                      }
                      onPickTarget={() => setPanel({ type: "line", lineId: l.lineId })}
                      onLabel={(label) => patchLine(l.lineId, { label })}
                      onAmount={(amount) => patchLine(l.lineId, { amount })}
                    />
                  ))}
                </ul>
              )}
              <div className="payroll-add">
                <button type="button" className="text-btn" onClick={() => addLine(kind)}>
                  {addLineLabel(kind)}
                </button>
              </div>
            </section>
          );
        })}
      </main>

      {panel?.type === "account" && (
        <AccountPanel
          title="入金する資産"
          accounts={selectableAccounts(accounts, p.accountId || null)}
          selectedId={p.accountId || null}
          lastUsedId={null}
          onSelect={(id) => {
            setP({ ...p, accountId: id });
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel?.type === "line" && panelLine && (
        <TargetPanel
          kind={panelLine.kind}
          currentId={(panelLine.kind === "settlement" ? panelLine.accountId : panelLine.categoryId) || null}
          accounts={accounts}
          categories={categories}
          payAccountId={p.accountId || null}
          onPick={(id) => {
            patchLine(panelLine.lineId, panelLine.kind === "settlement" ? { accountId: id } : { categoryId: id });
            setPanel(null);
          }}
          onClose={() => setPanel(null)}
        />
      )}
      {panel === null && (
        <>
          <TakeHome totals={totals} />
          <footer className="entry-footer">
            {!isNew && <button type="button" className="secondary-btn danger-text" disabled={saving} onClick={() => setSheet("delete")}>削除</button>}
            <button type="button" className="primary-btn save-btn" disabled={saving} onClick={() => void save()}>
              保存
            </button>
          </footer>
        </>
      )}

      {lineMonthsId && p.lines.some((l) => l.lineId === lineMonthsId) && (
        <PayMonthsSheet
          title="入る月"
          everyLabel={p.months && p.months.length > 0 ? "毎回" : "毎月"}
          pickLabel="月を選ぶ"
          choices={p.months && p.months.length > 0 ? p.months : undefined}
          hint={p.months && p.months.length > 0 ? "このひな形の支給する月のうち、この行が入る月を選びます。選んだ月だけ、入力で最初から ☑ が付き、見通しにも入ります。" : "入る月だけ、毎月の入力で最初から ☑ が付き、見通しにも入ります（例：通勤費の4月と10月）。"}
          value={p.lines.find((l) => l.lineId === lineMonthsId)?.months}
          onDecide={(months) => {
            patchLine(lineMonthsId, { months: decideLineMonths(months, p.months) });
            setLineMonthsId(null);
          }}
          onClose={() => setLineMonthsId(null)}
        />
      )}
      {sheet === "months" && (
        <PayMonthsSheet
          value={p.months}
          onDecide={(months) => {
            const next = { ...p };
            if (months) next.months = months;
            else delete next.months;
            setP(next);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "day" && (
        <NumberSheet
          title="支給日"
          description="1〜31日。31日にすると、短い月は月末になります"
          kind="days"
          value={p.day}
          validate={(n) => (n !== null && Number.isInteger(n) && n >= 1 && n <= 31 ? null : "支給日は1〜31日で入れてください")}
          onSave={(n) => setP({ ...p, day: n })}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "shift" && (
        <ChoiceSheet<HolidayShift> title="休日なら" options={SHIFT_OPTIONS} value={p.holidayShift} onSelect={(v) => setP({ ...p, holidayShift: v })} onClose={() => setSheet(null)} />
      )}
      {sheet === "paydayDiff" && diffAsk && (
        <BottomSheet title="給料日が違います" onClose={() => onDone(savedMessage)} headerAction={<SheetClose onClick={() => onDone(savedMessage)} />}>
          <p className="sheet-message">
            このひな形の支給日（{payScheduleText(diffAsk)}）は、{paydayDiffMessage(settings)}。予算は設定の給料日で区切っています。
          </p>
          <div className="sheet-actions">
            <button type="button" className="secondary-btn" disabled={saving} onClick={() => void keepPayday()}>
              このままにする
            </button>
            <button type="button" className="primary-btn" disabled={saving} onClick={() => void followPayday()}>
              区切りもこの日にする
            </button>
          </div>
        </BottomSheet>
      )}
      {sheet === "delete" && (
        <ConfirmSheet
          title="このひな形を削除しますか"
          message="入れ済みの給料明細（収入・支出・振替）は残ります。"
          confirmLabel="削除する"
          danger
          busy={saving}
          onConfirm={() => void remove()}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "discard" && (
        <ConfirmSheet title="入力した内容を破棄しますか" message="ここまでの入力は保存されません。" confirmLabel="破棄" cancelLabel="キャンセル" danger onConfirm={onBack} onClose={() => setSheet(null)} />
      )}
    </div>
  );
}

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

/** 支給する月：毎月／毎年（月を複数選ぶ。例：賞与の6月と12月） */
function PayMonthsSheet({
  value,
  onDecide,
  onClose,
  title = "支給する月",
  everyLabel = "毎月",
  pickLabel = "毎年（月を選ぶ）",
  hint = "支給する月をすべて選びます（例：賞与なら6月と12月）。選んだ月だけ、見通しに手取りの見込みが入ります。",
  choices = MONTHS,
}: {
  value: number[] | undefined;
  onDecide: (months: number[] | undefined) => void;
  onClose: () => void;
  title?: string;
  everyLabel?: string;
  pickLabel?: string;
  hint?: string;
  /** 選べる月（行の入る月では、ひな形の支給する月だけ。v1.10.0） */
  choices?: readonly number[];
}) {
  const [yearly, setYearly] = useState(value !== undefined && value.length > 0);
  const [picked, setPicked] = useState<number[]>(value ?? []);
  const toggle = (m: number) => setPicked((cur) => (cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m].sort((a, b) => a - b)));
  return (
    <BottomSheet title={title} onClose={onClose} headerAction={<SheetClose onClick={onClose} />}>
      <div className="segmented" role="group" aria-label="支給の周期">
        <button type="button" className={`seg${!yearly ? " on" : ""}`} aria-pressed={!yearly} onClick={() => setYearly(false)}>
          {everyLabel}
        </button>
        <button type="button" className={`seg${yearly ? " on" : ""}`} aria-pressed={yearly} onClick={() => setYearly(true)}>
          {pickLabel}
        </button>
      </div>
      {yearly && (
        <>
          <p className="field-hint">{hint}</p>
          <div className="pay-month-grid" role="group" aria-label={title}>
            {choices.map((m) => (
              <button key={m} type="button" className={`chip${picked.includes(m) ? " on" : ""}`} aria-pressed={picked.includes(m)} onClick={() => toggle(m)}>
                {m}月
              </button>
            ))}
          </div>
        </>
      )}
      <div className="sheet-actions save-band">
        <button type="button" className="primary-btn" disabled={yearly && picked.length === 0} onClick={() => onDecide(yearly ? normalizePayMonths(picked) : undefined)}>
          決める
        </button>
      </div>
    </BottomSheet>
  );
}
