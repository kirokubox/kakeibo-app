import { outstandingGroups, outstandingSummary } from "./reimburseLogic";
import { DEFAULT_SUBSCRIPTION_TARGET } from "./subscriptionLogic";
import { txTagIds } from "./tagLogic";
import { useEffect, useMemo, useRef, useState } from "react";
import { TagListView } from "./TagListView";
import { AiExportCard } from "./AiExportCard";
import { backupFileName, parseBackup } from "./backup";
import { SHIFT_LABELS } from "./accountLogic";
import { BudgetRuleView } from "./BudgetRuleView";
import { ChoiceSheet, ConfirmSheet } from "./BottomSheet";
import { isManualBudget, resolvePlans } from "./budgetLogic";
import { DayTypeCalendarView } from "./DayTypeCalendarView";
import { ruleAt } from "./dayBudgetLogic";
import { CategoriesView } from "./CategoriesView";
import { APP_VERSION, STORE_LABELS } from "./constants";
import { formatDateTimeJa, todayKey } from "./dateUtils";
import { downloadTextFile } from "./fileUtils";
import { Icon } from "./Icon";
import { defaultImportSettings, indexExisting, missingSurplusReserves, planImport, recordsToWrite, settingsAfterImport, sourceNote, totalsOf } from "./importPreview";
import type { ImportPlan } from "./importPreview";
import { resetSuggestIndex } from "./suggestStore";
import { formatYen } from "./money";
import { NumberSheet } from "./NumberSheet";
import { PayrollEntryView } from "./PayrollEntryView";
import { paydayDiffNotes } from "./payrollLogic";
import { startOf } from "./settingsTarget";
import type { SettingsTarget } from "./settingsTarget";
import { TargetListView } from "./TargetListView";
import { PayrollTemplateView } from "./PayrollTemplateView";
import { FavoritesView } from "./FavoritesView";
import { RecurringListView } from "./RecurringListView";
import { validateDefenseFund, validatePayday, validateReminderDays } from "./settingsLogic";
import { exportBackup, getAll, getAllData, requestPersistentStorage, writeImported } from "./storage";
import type { PersistenceState } from "./storage";
import { stampImportedWeeks } from "./weekSurplusLogic";
import { DATA_STORE_NAMES } from "./types";
import { useToast } from "./Toast";
import type { BackupFile, BackupSource, BudgetMonthBoundary, HolidayShift, HomeMainFigure, Payroll, RecordingField, Settings, WeekStart } from "./types";

interface Props {
  settings: Settings;
  /** 開いたときに最初に出す画面（外から直接開くとき。v1.9.0）。指定なしは設定の一番上。直接開いたときは、戻る・閉じるで開いた元の画面へ戻る */
  initialTarget?: SettingsTarget | null;
  /** 直接開いた先で保存したときの知らせの出し先（元の画面へ戻ったあとも見えるように） */
  notify?: (message: string) => void;
  persistence: PersistenceState;
  onPersistenceChange: (state: PersistenceState) => void;
  onSettingsChange: (next: Settings) => Promise<void>;
  onClose: () => void;
}

interface Preview {
  fileName: string;
  exportedAt: string;
  backup: BackupFile;
  plan: ImportPlan;
  /** 変換スクリプトで作ったファイルの取り込み元 */
  source?: BackupSource;
}

type SettingSheet = "payday" | "shift" | "fund" | "boundary" | "figure" | "reminder" | "weekStart";

const SHIFT_OPTIONS: Array<{ value: HolidayShift; label: string }> = (["before", "after", "none"] as const).map((value) => ({ value, label: SHIFT_LABELS[value] }));
const BOUNDARY_OPTIONS: Array<{ value: BudgetMonthBoundary; label: string; description: string }> = [
  { value: "calendar", label: "1日", description: "毎月1日から末日まで" },
  { value: "payday", label: "給料日", description: "給料日から次の給料日の前日まで" },
];
const WEEK_START_OPTIONS: Array<{ value: WeekStart; label: string }> = [
  { value: "monday", label: "月曜" },
  { value: "sunday", label: "日曜" },
];
const FIGURE_OPTIONS: Array<{ value: HomeMainFigure; label: string }> = [
  { value: "remaining", label: "今週あと◯円" },
  { value: "spent", label: "今週使った額" },
];

/** 設定の1行：項目名と今の値。タップで変える */
function SettingRow({ label, value, onClick }: { label: string; value: string; onClick?: () => void }) {
  const inner = (
    <>
      <span className="setting-label">{label}</span>
      <span className="setting-value">{value}</span>
      {onClick && <Icon name="chevron-right" size={18} />}
    </>
  );
  return onClick ? (
    <button type="button" className="setting-row" onClick={onClick}>
      {inner}
    </button>
  ) : (
    <div className="setting-row static">{inner}</div>
  );
}

/** オン・オフはその場で切り替える（一般アプリの設定と同じ。開かない。v0.20.0） */
function SwitchRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="setting-row switch-row">
      <span className="setting-label">{label}</span>
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

const PERSISTENCE_TEXT: Record<PersistenceState, string> = {
  granted: "許可されています",
  denied: "許可されていません",
  unsupported: "このブラウザでは確認できません",
};

export function SettingsView({ settings, initialTarget = null, notify, persistence, onPersistenceChange, onSettingsChange, onClose }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string; /** 「読み込む」のすぐ上に出す（画面の上のお知らせは、押した位置から見えないため） */ atImport?: true } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [doAdd, setDoAdd] = useState(true);
  const [doUpdate, setDoUpdate] = useState(true);
  /** 「設定も読み込む」（今の設定を、ファイルの設定で置き換える）。本人用の初期データのときだけ、初期でオン */
  const [doSettings, setDoSettings] = useState(false);
  const [start] = useState(() => startOf(initialTarget));
  const direct = start.direct;
  /** 直接開いた先から戻る：設定の一番上ではなく、開いた元の画面へ（保存したときは知らせを元の画面で出す） */
  const exit = (message?: string) => {
    if (message) notify?.(message);
    onClose();
  };
  const [page, setPage] = useState<null | "expense" | "income">(start.categories ? start.categories.kind : null);
  const [categoriesTarget, setCategoriesTarget] = useState(start.categories);
  /** データの下の画面：AIに渡す書き出し（v0.20.0。前は設定の2番目に大きなカードで出ていた） */
  const [aiPage, setAiPage] = useState(false);
  /** 入力の設定の下の画面：繰り返し・よく使う入力・給料明細のひな形・給料明細を入れる */
  const [inputPage, setInputPage] = useState<null | { page: "recurring"; recurringId?: string } | { page: "favorites" } | { page: "tags" } | { page: "payroll"; payrollId?: string; newTemplate?: boolean } | { page: "payrollEntry"; payrollId: string }>(start.inputPage);
  const [sheet, setSheet] = useState<SettingSheet | null>(start.sheet);
  const [askMonthStart, setAskMonthStart] = useState(false);
  /** 外から直接開いた数字のシート。閉じたら設定の一番上ではなく開いた元の画面へ戻る */
  const directSheet = useRef(start.sheet !== null);
  const closeSheet = () => {
    setSheet(null);
    if (directSheet.current) {
      directSheet.current = false;
      onClose();
    }
  };
  /** 給料日と予算の下の画面：予算の決め方・日の種類のカレンダー・分類の目安 */
  const [budgetPage, setBudgetPage] = useState<null | "rule" | "calendar" | "targets">(start.budgetPage);
  /** 外から直接開いた画面かどうか（戻るで、設定の一番上ではなく開いた元へ戻る） */
  const budgetDirect = useRef(start.budgetPage !== null);
  const inputDirect = useRef(start.inputPage !== null);
  /** 予算の決め方の画面から開いた分類の目安（決め方の入力を残したまま重ねる） */
  const [ruleTargets, setRuleTargets] = useState(false);
  const [toast, showToast] = useToast();
  /** 違う支給日のひな形（給料日の行の下に小さく出す） */
  const [payrolls, setPayrolls] = useState<Payroll[]>([]);
  useEffect(() => {
    let cancelled = false;
    getAll("payrolls")
      .then((list) => !cancelled && setPayrolls(list))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [inputPage, settings.payday, settings.paydayHolidayShift]);
  const paydayNotes = useMemo(() => paydayDiffNotes(payrolls, settings), [payrolls, settings]);

  // 「バックアップから追加」の案内から開いたとき：データの節までスクロール
  useEffect(() => {
    if (start.scrollTo === "data") document.getElementById("settings-data")?.scrollIntoView({ block: "start" });
  }, [start.scrollTo]);

  /** 変えたらすぐ保存して、短く知らせる */
  const change = async (patch: Partial<Settings>, notice = "保存しました") => {
    try {
      await onSettingsChange({ ...settings, ...patch });
      if (directSheet.current) notify?.(notice);
      else showToast(notice, notice.length > 20 ? 5000 : 2400);
    } catch (error) {
      setMessage({ kind: "error", text: `保存できませんでした：${error instanceof Error ? error.message : "不明なエラー"}` });
    }
  };

  const changeRecordingField = async (field: RecordingField, enabled: boolean) => {
    const patch: Partial<Settings> = { recordingFields: { ...settings.recordingFields, [field]: enabled } };
    if (field === "tags" && !enabled && settings.subscriptionTarget?.kind === "tag") {
      patch.subscriptionTarget = DEFAULT_SUBSCRIPTION_TARGET;
      patch.subscriptionTargetReset = true;
    }
    if (enabled) {
      await change(patch);
      return;
    }
    try {
      const transactions = (await getAll("transactions")).filter((tx) => tx.deletedAt === null);
      const counts = {
        tags: () => transactions.filter((tx) => txTagIds(tx).length > 0).length,
        memo: () => transactions.filter((tx) => tx.memo.trim()).length,
        reimbursement: () => transactions.filter((tx) => tx.reimbursement || tx.settles).length,
      };
      const count = counts[field]();
      const outstanding = field === "reimbursement" ? outstandingSummary(outstandingGroups(transactions)).count : 0;
      const notices = [
        ...(count ? [`入っている${count}件は残ります。オンに戻すとまた出ます`] : []),
        ...(outstanding ? [`未回収の立替が${outstanding}件あります。回収するまでホームに出ます`] : []),
      ];
      await change(patch, notices.join("。") || "保存しました");
    } catch (error) {
      setMessage({ kind: "error", text: `保存できませんでした：${error instanceof Error ? error.message : "不明なエラー"}` });
    }
  };

  const handleExport = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const { backup, settings: updated } = await exportBackup();
      downloadTextFile(backupFileName(todayKey()), JSON.stringify(backup, null, 2));
      await onSettingsChange(updated);
      setMessage({ kind: "ok", text: "バックアップを保存しました。ダウンロードしたファイルは、公開される場所（GitHubなど）に置かないでください。" });
    } catch (error) {
      setMessage({ kind: "error", text: `バックアップを保存できませんでした：${error instanceof Error ? error.message : "不明なエラー"}` });
    } finally {
      setBusy(false);
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setMessage(null);
    setPreview(null);
    try {
      const result = parseBackup(await file.text());
      if (!result.ok) {
        setMessage({ kind: "error", text: `読み込めませんでした（何も保存していません）：${result.reason}` });
        return;
      }
      const plan = planImport(result.backup, indexExisting(await getAllData()));
      setPreview({ fileName: file.name, exportedAt: result.backup.exportedAt, backup: result.backup, plan, source: result.backup.source });
      setDoAdd(true);
      setDoUpdate(true);
      setDoSettings(defaultImportSettings(result.backup));
    } catch (error) {
      setMessage({ kind: "error", text: `読み込めませんでした（何も保存していません）：${error instanceof Error ? error.message : "不明なエラー"}` });
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const handleApply = async () => {
    if (!preview) return;
    setBusy(true);
    setMessage(null);
    try {
      const records = recordsToWrite(preview.plan, { add: doAdd, update: doUpdate });
      // 「設定も読み込む」：ファイルの設定で置き換える（lastBackupAt は今の端末の値を残す）
      const nextSettings = settingsAfterImport(settings, preview.backup, doSettings);
      // 行き先が無いまま設定だけ入れると、次のバックアップが読み込めなくなる。何も書く前に止める（v4.9.0）
      const missing = missingSurplusReserves(nextSettings, await getAll("reserves"), records.reserves);
      if (missing.length > 0) {
        const names = missing.map((id) => `「${preview.backup.reserves.find((r) => r.id === id)?.name ?? id}」`).join("");
        setMessage({ kind: "error", atImport: true, text: `読み込んでいません：設定にある週の余りの行き先${names}が、この端末にありません。「新しく足す」もオンにして読み込んでください。` });
        return;
      }
      // 設定を含めない取り込み：週の余りの記録に、元の端末での決め方を書き添える（この端末の設定は変えない。v4.9.0）
      if (!doSettings) records.reserveMoves = stampImportedWeeks(records.reserveMoves, preview.backup, { settings, budgetSnapshots: [...records.budgetSnapshots, ...(await getAll("budgetSnapshots"))] });
      await writeImported(records);
      resetSuggestIndex(); // 内容・メモの候補の集計は、次に使うとき作り直す
      if (nextSettings) await onSettingsChange(nextSettings);
      const t = totalsOf(preview.plan);
      const added = doAdd ? t.add : 0;
      const updated = doUpdate ? t.update : 0;
      setMessage({ kind: "ok", text: `読み込みました：新しく足した ${added} 件、更新した ${updated} 件。${nextSettings ? "設定も読み込みました。" : ""}` });
      setPreview(null);
    } catch (error) {
      setMessage({ kind: "error", atImport: true, text: `保存できなかったため、何も書き込んでいません：${error instanceof Error ? error.message : "不明なエラー"}` });
    } finally {
      setBusy(false);
    }
  };

  const handlePersist = async () => {
    onPersistenceChange(await requestPersistentStorage());
  };

  const totals = preview ? totalsOf(preview.plan) : null;
  const nothingToWrite = totals !== null && !doSettings && (doAdd ? totals.add : 0) + (doUpdate ? totals.update : 0) === 0;

  if (page) {
    return (
      <>
        <CategoriesView
          initialKind={page}
          initialTarget={categoriesTarget && (categoriesTarget.groupId || categoriesTarget.leafId || categoriesTarget.newLeafIn || categoriesTarget.newGroup) ? categoriesTarget : null}
          onBack={() => (categoriesTarget ? onClose() : setPage(null))}
          onExit={categoriesTarget ? exit : undefined}
        />
      </>
    );
  }
  if (aiPage) {
    return (
      <>
        <header className="topbar">
          <button type="button" className="icon-btn" aria-label="戻る" onClick={() => setAiPage(false)}>
            <Icon name="chevron-left" size={22} />
          </button>
          <h1 className="topbar-title">AIに渡す書き出し</h1>
        </header>
        <main className="content">
          <AiExportCard weekStart={settings.weekStart} />
        </main>
      </>
    );
  }
  const today = todayKey();
  const budgetRule = isManualBudget(settings) ? ruleAt(resolvePlans(settings), today) : null;
  const budgetRuleLabel = settings.budgetMode === "none" ? "使わない" : !isManualBudget(settings)
    ? "自動"
    : budgetRule?.kind === "perDay"
      ? "1日の額"
      : budgetRule?.kind === "dayTypes"
        ? "日の種類ごと"
        : "区切りの合計";
  /** 設定の中の画面から戻る（直接開いたときは、開いた元の画面へ） */
  const backFromBudget = () => (budgetDirect.current ? onClose() : setBudgetPage(null));
  if (budgetPage === "targets") {
    return <TargetListView onBack={backFromBudget} onOpenCategories={() => { setBudgetPage(null); setCategoriesTarget(null); setPage("expense"); }} />;
  }
  if (budgetPage === "rule") {
    return (
      <>
        <div style={{ display: ruleTargets ? "none" : "contents" }}>
          <BudgetRuleView settings={settings} today={today} onSave={onSettingsChange} onBack={backFromBudget} showToast={showToast} onOpenTargets={() => setRuleTargets(true)} />
        </div>
        {ruleTargets && <TargetListView onBack={() => setRuleTargets(false)} onOpenCategories={() => { setRuleTargets(false); setBudgetPage(null); setCategoriesTarget(null); setPage("expense"); }} />}
        {toast}
      </>
    );
  }
  if (budgetPage === "calendar") {
    return (
      <>
        <DayTypeCalendarView settings={settings} today={today} onSettingsChange={onSettingsChange} onBack={backFromBudget} showToast={showToast} />
        {toast}
      </>
    );
  }
  /** 入力の下の画面から戻る（直接開いたときは、開いた元の画面へ） */
  const backFromInput = () => (inputDirect.current ? onClose() : setInputPage(null));
  if (inputPage?.page === "recurring") return <RecurringListView today={today} onBack={backFromInput} initialRecurringId={inputPage.recurringId ?? null} notify={inputDirect.current ? (m) => notify?.(m) : undefined} />;
  if (inputPage?.page === "tags") return <TagListView onBack={backFromInput} />;
  if (inputPage?.page === "favorites") {
    return (
      <>
        <FavoritesView onClose={backFromInput} showToast={showToast} />
        {toast}
      </>
    );
  }
  if (inputPage?.page === "payroll") {
    return (
      <>
        <PayrollTemplateView
          settings={settings}
          today={today}
          onBack={backFromInput}
          onEnterMonth={(payrollId) => setInputPage({ page: "payrollEntry", payrollId })}
          onSettingsChange={onSettingsChange}
          initialPayrollId={inputPage.payrollId ?? null}
          initialNew={inputPage.newTemplate === true}
          notify={inputDirect.current ? (m) => notify?.(m) : undefined}
        />
        {toast}
      </>
    );
  }
  if (inputPage?.page === "payrollEntry") {
    return (
      <>
        <PayrollEntryView
          payrollId={inputPage.payrollId}
          batchId={null}
          today={today}
          showToast={showToast}
          onClose={() => setInputPage({ page: "payroll" })}
          onSaved={(m) => {
            setInputPage({ page: "payroll" });
            showToast(m);
          }}
        />
        {toast}
      </>
    );
  }

  return (
    <>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={onClose}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">設定</h1>
      </header>
      <main className="content">
        {message && !(message.atImport && preview) && (
          <p className={`notice ${message.kind === "error" ? "danger" : "ok"}`} role={message.kind === "error" ? "alert" : "status"}>
            {message.text}
          </p>
        )}

        <section className="card settings-group">
          <h2>給料</h2>
          <div className="setting-list">
            <SettingRow label="給料日" value={`毎月${settings.payday}日`} onClick={() => setSheet("payday")} />
            {paydayNotes.length > 0 && (
              <p className="setting-sub-note">
                {paydayNotes.map((n) => (
                  <span key={n}>{n}</span>
                ))}
              </p>
            )}
            <SettingRow label="給料日が休日なら" value={SHIFT_LABELS[settings.paydayHolidayShift]} onClick={() => setSheet("shift")} />
            <SettingRow label="給料明細" value="" onClick={() => setInputPage({ page: "payroll" })} />
          </div>
        </section>
        <p className="settings-foot">給料が入る日と、給料明細のひな形です。</p>

        <section className="card settings-group">
          <h2>期間</h2>
          <div className="setting-list">
            <SettingRow label="月の始まり" value={settings.budgetMonthBoundary === "payday" ? "給料日" : "1日"} onClick={() => setSheet("boundary")} />
            <SettingRow label="週の始まり" value={settings.weekStart === "sunday" ? "日曜" : "月曜"} onClick={() => setSheet("weekStart")} />
          </div>
        </section>
        <p className="settings-foot">1か月と1週間の始まりです。ホーム・予算・見通し・集計の期間がこれで決まります。</p>

        <section className="card settings-group">
          <h2>予算</h2>
          <div className="setting-list">
            <SettingRow label="予算の決め方" value={budgetRuleLabel} onClick={() => setBudgetPage("rule")} />
            {budgetRule?.kind === "dayTypes" && <SettingRow label="日の種類のカレンダー" value="" onClick={() => setBudgetPage("calendar")} />}
            <SettingRow label="生活防衛資金" value={formatYen(settings.defenseFund)} onClick={() => setSheet("fund")} />
          </div>
        </section>
        <p className="settings-foot">生活防衛資金は、使える額から先に外しておくお金です。</p>

        <section className="card settings-group">
          <h2>記録</h2>
          <div className="setting-list">
            <h3 className="settings-subheading">記録する項目</h3>
            {([["tags", "タグ"], ["memo", "メモ"], ["reimbursement", "立替"]] as const).map(([field, label]) => (
              <SwitchRow key={field} label={label} checked={settings.recordingFields?.[field] !== false}
                onChange={(enabled) => void changeRecordingField(field, enabled)} />
            ))}
            <SettingRow label="支出の分類" value="" onClick={() => setPage("expense")} />
            <SettingRow label="収入の分類" value="" onClick={() => setPage("income")} />
            <SettingRow label="分類の目安" value="" onClick={() => setBudgetPage("targets")} />
            <SettingRow label="タグ" value="" onClick={() => setInputPage({ page: "tags" })} />
          </div>
        </section>

        <section className="card settings-group">
          <h2>入力</h2>
          <div className="setting-list">
            <SettingRow label="繰り返し" value="" onClick={() => setInputPage({ page: "recurring" })} />
            <SettingRow label="よく使う入力" value="" onClick={() => setInputPage({ page: "favorites" })} />
          </div>
        </section>

        <section className="card settings-group">
          <h2>表示</h2>
          <div className="setting-list">
            <SwitchRow label="かんたん表示" checked={settings.simpleMode === true} onChange={(v) => void change({ simpleMode: v })} />
            {settings.budgetMode !== "none" && <SettingRow label="ホームの主な数字" value={settings.homeMainFigure === "remaining" ? "今週あと◯円" : "今週使った額"} onClick={() => setSheet("figure")} />}
          </div>
        </section>
        <p className="settings-foot">かんたん表示は、ホームと見通しの項目を少なくします。計算は変わりません。</p>

        <section className="card settings-group" id="settings-data">
          <h2>データ</h2>
          <div className="setting-list">
            <SettingRow label="バックアップを保存" value={settings.lastBackupAt ? formatDateTimeJa(settings.lastBackupAt) : "まだ保存していません"} onClick={busy ? undefined : () => void handleExport()} />
            <SettingRow label="バックアップから追加" value="" onClick={busy ? undefined : () => fileInput.current?.click()} />
            <SettingRow label="バックアップのお知らせ" value={`${settings.backupReminderDays}日ごと`} onClick={() => setSheet("reminder")} />
            <SettingRow label="AIに渡す書き出し" value="" onClick={() => setAiPage(true)} />
            <SettingRow label="消えにくい保存" value={PERSISTENCE_TEXT[persistence]} onClick={persistence === "denied" ? () => void handlePersist() : undefined} />
          </div>
          <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={(e) => void handleFile(e.target.files?.[0])} />
          {preview && totals && (
            <div className="preview" aria-live="polite">
              <h3>読み込む内容の確認</h3>
              <p className="muted small">
                {preview.fileName}（{formatDateTimeJa(preview.exportedAt)} 保存）。まだ何も保存していません。
              </p>
              {preview.backup.profile && <p className="source-note">本人用の初期データです（{preview.backup.profile.label}）</p>}
              {sourceNote(preview.source, preview.plan.transactions.total) && <p className="source-note">{sourceNote(preview.source, preview.plan.transactions.total)}</p>}
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>種類</th>
                      <th>件数</th>
                      <th>足す</th>
                      <th>更新</th>
                      <th>飛ばす</th>
                    </tr>
                  </thead>
                  <tbody>
                    {DATA_STORE_NAMES.map((name) => {
                      const p = preview.plan[name];
                      if (p.total === 0) return null;
                      return (
                        <tr key={name}>
                          <td>{STORE_LABELS[name]}</td>
                          <td>{p.total.toLocaleString("ja-JP")}</td>
                          <td>{p.add.length.toLocaleString("ja-JP")}</td>
                          <td>{p.update.length.toLocaleString("ja-JP")}</td>
                          <td>{(p.same + p.older).toLocaleString("ja-JP")}</td>
                        </tr>
                      );
                    })}
                    <tr className="total">
                      <td>合計</td>
                      <td>{totals.total.toLocaleString("ja-JP")}</td>
                      <td>{totals.add.toLocaleString("ja-JP")}</td>
                      <td>{totals.update.toLocaleString("ja-JP")}</td>
                      <td>{totals.skipped.toLocaleString("ja-JP")}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <p className="muted small">
                「飛ばす」は、同じものが同じ状態で入っている、または今のデータの方が新しいもの。設定は、下の「設定も読み込む」をオンにしたときだけ置き換えます。
              </p>
              <label className="check">
                <input type="checkbox" checked={doAdd} onChange={(e) => setDoAdd(e.target.checked)} />
                新しく足す（{totals.add.toLocaleString("ja-JP")} 件）
              </label>
              <label className="check">
                <input type="checkbox" checked={doUpdate} onChange={(e) => setDoUpdate(e.target.checked)} />
                同じものは、新しい方で更新する（{totals.update.toLocaleString("ja-JP")} 件）
              </label>
              <label className="check">
                <input type="checkbox" checked={doSettings} onChange={(e) => setDoSettings(e.target.checked)} />
                設定も読み込む（今の設定を、ファイルの設定で置き換えます）
              </label>
              {message?.atImport && <p className="notice danger" role="alert">{message.text}</p>}
              <div className="actions">
                <button type="button" className="primary-btn" disabled={busy || nothingToWrite} onClick={handleApply}>
                  読み込む
                </button>
                <button type="button" className="secondary-btn" disabled={busy} onClick={() => setPreview(null)}>
                  キャンセル
                </button>
              </div>
            </div>
          )}
        </section>
        <p className="settings-foot">バックアップは今あるデータを消さずに足します。ブラウザのサイトデータを消したときや機種変更のときは、バックアップから戻します。</p>

        <section className="card settings-group">
          <h2>このアプリについて</h2>
          <p>アクセス数を数えるため、Cloudflare Web Analytics を使っています。Cookieは使わず、入力したデータは送りません。</p>
          <div className="setting-list">
            <SettingRow label="バージョン" value={APP_VERSION} />
          </div>
        </section>
      </main>

      {sheet === "payday" && (
        <NumberSheet title="給料日" description="1〜31日。その月にない日は月末になります" kind="days" value={settings.payday} validate={(n) => validatePayday(n)} onSave={async (n) => {
          // 月の始まりが1日のまま給料日を入れたら、1回だけ「月の始まりも給料日にしますか」を聞く（v4.1.0）
          const ask = settings.budgetMonthBoundary === "calendar" && !settings.monthStartAsked;
          if (ask) {
            // 問いのシートに「保存しました」が重ならないよう、ここではお知らせを出さない
            await onSettingsChange({ ...settings, payday: n, paydayConfigured: true, monthStartAsked: true });
            setAskMonthStart(true);
          } else await change({ payday: n, paydayConfigured: true });
        }} onClose={closeSheet} />
      )}
      {askMonthStart && (
        <ConfirmSheet
          title="月の始まりも給料日にしますか"
          message="給料日にすると、予算の月・集計の月・見通し・使える額の期限を、給料日から次の給料日の前日までで区切ります。あとから設定の「月の始まり」で変えられます。"
          confirmLabel="給料日にする"
          cancelLabel="1日のまま"
          onConfirm={() => {
            setAskMonthStart(false);
            void change({ budgetMonthBoundary: "payday" }, "月の始まりを給料日にしました");
          }}
          onClose={() => setAskMonthStart(false)}
        />
      )}
      {sheet === "fund" && (
        <NumberSheet title="生活防衛資金" description="使える額から先に外しておくお金です" kind="yen" value={settings.defenseFund} validate={(n) => validateDefenseFund(n)} onSave={(n) => change({ defenseFund: n })} onClose={closeSheet} />
      )}
      {sheet === "reminder" && (
        <NumberSheet title="お知らせまでの日数" description="最後にバックアップを保存してから、この日数がたったらお知らせします（1〜90日）" kind="days" value={settings.backupReminderDays} validate={(n) => validateReminderDays(n)} onSave={(n) => change({ backupReminderDays: n })} onClose={closeSheet} />
      )}
      {sheet === "shift" && (
        <ChoiceSheet title="給料日が休日なら" options={SHIFT_OPTIONS} value={settings.paydayHolidayShift} onSelect={(v) => void change({ paydayHolidayShift: v })} onClose={closeSheet} />
      )}
      {sheet === "boundary" && (
        <ChoiceSheet
          title="月の始まり"
          options={BOUNDARY_OPTIONS}
          value={settings.budgetMonthBoundary}
          onSelect={(v) => {
            if (v !== settings.budgetMonthBoundary) void change({ budgetMonthBoundary: v, monthStartAsked: true }, "次の月から新しい区切りで予算を決めます。集計・見通し・使える額はすぐ変わります。これまでの予算の記録は変わりません");
          }}
          onClose={closeSheet}
        />
      )}
      {sheet === "weekStart" && (
        <ChoiceSheet
          title="週の始まり"
          options={WEEK_START_OPTIONS}
          value={settings.weekStart}
          onSelect={(v) => {
            if (v !== settings.weekStart) void change({ weekStart: v }, "次の週から新しい始まりで予算を決めます。今週の予算とこれまでの記録は変わりません");
          }}
          onClose={closeSheet}
        />
      )}
      {sheet === "figure" && (
        <ChoiceSheet title="ホームの主な数字" options={FIGURE_OPTIONS} value={settings.homeMainFigure} onSelect={(v) => void change({ homeMainFigure: v })} onClose={closeSheet} />
      )}
      {toast}
    </>
  );
}
