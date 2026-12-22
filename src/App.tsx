import { useNavigation, restoredTab } from "./navigation";
import { RecordingFieldsContext } from "./recordingFields";
import { useCallback, useEffect, useRef, useState } from "react";
import { defaultSettings } from "./constants";
import { AssetsView } from "./AssetsView";
import { ensureBudgets } from "./budgetStore";
import { EntriesView } from "./EntriesView";
import { EntryView, entryKey } from "./EntryView";
import type { EntryMode } from "./EntryView";
import { FavoritesView } from "./FavoritesView";
import { HomeView } from "./HomeView";
import type { DateRange } from "./periodLogic";
import { SearchView } from "./SearchView";
import { OutlookView } from "./OutlookView";
import { todayKey } from "./dateUtils";
import { PayrollEntryView } from "./PayrollEntryView";
import { RecurringLabelsContext, generateDueRecurrings, loadRecurringLabels } from "./recurringStore";
import { TagDefsContext, loadActiveTags } from "./tagStore";
import type { TagDef } from "./types";
import { getSuggestIndex } from "./suggestStore";
import { useToast } from "./Toast";
import { SettingsView } from "./SettingsView";
import type { SettingsTarget } from "./settingsTarget";
import { SummaryView } from "./SummaryView";
import { TabBar } from "./TabBar";
import type { TabId } from "./TabBar";
import { getAll, getSettings, requestPersistentStorage, saveSettings, seedCategoriesIfEmpty, seedTagsIfEmpty } from "./storage";
import type { PersistenceState } from "./storage";
import type { TopHandlers } from "./TopActions";
import type { Id, Settings, Transaction } from "./types";
import { migrateWeekSurplus } from "./weekSurplusLogic";

/** 給料明細の入力画面を開く指定（payrollId が null ならひな形を選ぶ。batchId があれば1枚まるごと直す） */
interface PayrollTarget {
  payrollId: Id | null;
  batchId: Id | null;
}

/** 週の余りの行き先の履歴が無ければ、旧「ゆとり」の設定から作る。あれば同じものを返す */
async function withWeekSurplus(s: Settings): Promise<Settings> {
  return s.weekSurplus ? s : migrateWeekSurplus(s, await getAll("reserves"));
}

export default function App() {
  const [tab, setTab] = useState<TabId>(() => restoredTab(["home", "entries", "summary", "outlook", "assets"] as const, "home"));
  const [showSettings, setShowSettings] = useState(false);
  /** 設定を開くとき最初に出す画面（外から直接開くとき。null は設定の一番上） */
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget | null>(null);
  /** 集計タブを開いたとき、ここへ寄せる（ホームのお知らせ「サブスクを見直す」から。表示する項目でオフでも出す） */
  const [summaryFocus, setSummaryFocus] = useState<"subscription" | null>(null);
  /** 資産タブを開いたとき、最初に開く資産（ホームの引き落とし予定から） */
  const [assetsOpenId, setAssetsOpenId] = useState<Id | null>(null);
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const [persistence, setPersistence] = useState<PersistenceState>("unsupported");
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [entry, setEntry] = useState<EntryMode | null>(null);
  const [payroll, setPayroll] = useState<PayrollTarget | null>(null);
  // 検索・よく使う入力は、いまのタブを残したまま上に重ねる（閉じると、期間・分類・位置がそのまま）
  const [searching, setSearching] = useState(false);
  const [favorites, setFavorites] = useState<{ range?: DateRange } | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [recurringLabels, setRecurringLabels] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [tagDefs, setTagDefs] = useState<readonly TagDef[]>([]);
  const [toast, showToast] = useToast();
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // 日付が変わったら（0時をまたいだ・長く開いたまま・戻ってきた）今日を更新する
  const [today, setToday] = useState(todayKey);
  const bump = useCallback(() => setDataVersion((v) => v + 1), []);
  const openNew = useCallback((date: string) => setEntry({ kind: "new", date }), []);
  const openEntry = useCallback((mode: EntryMode) => setEntry(mode), []);
  const openEdit = useCallback((tx: Transaction) => setEntry({ kind: "edit", tx }), []);
  /** 設定を開く。target を渡すと、その画面を直接開く（戻ると、いまの画面へ戻る。入力の途中の内容も残る） */
  const openSettings = useCallback((target?: SettingsTarget) => {
    setSettingsTarget(target ?? null);
    setShowSettings(true);
  }, []);
  const top: TopHandlers = {
    onSearch: () => setSearching(true),
    onFavorites: (range) => setFavorites({ range }),
    onSettings: () => openSettings(),
  };
  const summaryRoot = useRef<(() => void) | null>(null);
  const reselect = useNavigation(tab, tab === "home" ? null : () => {
    setSummaryFocus(null);
    setAssetsOpenId(null);
    setTab("home");
  });
  const selectTab = useCallback((next: TabId) => {
    setSummaryFocus(null);
    setAssetsOpenId(null);
    setTab(next);
  }, []);
  const openPayroll = useCallback((target: { payrollId?: Id; batchId?: Id }) => {
    setEntry(null);
    setPayroll({ payrollId: target.payrollId ?? null, batchId: target.batchId ?? null });
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await seedCategoriesIfEmpty();
        await seedTagsIfEmpty();
        // 内容・メモの候補の集計を、開いたときに1回だけ作っておく
        void getSuggestIndex().catch(() => undefined);
        // 週の余りの行き先の履歴が無い設定（v4.8.0 まで）は、旧「ゆとり」の設定から一度だけ作って保存する。
        // 保存しておくと、あとで設定を含めずに別のデータを取り込んでも、この端末の行き先は変わらない（v4.9.0）
        const stored = await getSettings();
        const loaded = await withWeekSurplus(stored);
        if (loaded !== stored) await saveSettings(loaded);
        if (!cancelled) setSettings(loaded);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : "データを開けませんでした");
      }
      // 起動時に永続ストレージを求める（拒否されても動く）
      const state = await requestPersistentStorage();
      if (!cancelled) {
        setPersistence(state);
        setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  /** 繰り返しの明細を、今日までに来た分だけ作る（同時に呼ばれても二重に作らない） */
  const runRecurring = useCallback(
    async (day: string) => {
      try {
        const n = await generateDueRecurrings(day);
        if (n > 0) {
          bump();
          showToast(`繰り返しの明細を${n}件入れました`, 4000);
        }
      } catch {
        // 保存できなかったときは何も作られていない。次に開いたときにもう一度試す
      }
    },
    [bump, showToast],
  );

  /** まだ決まっていない今週・今月の予算を決める(二重には作らない)。繰り返しの明細を作ったあとに呼ぶ */
  const runBudgets = useCallback(
    async (day: string, current: Settings) => {
      try {
        if ((await ensureBudgets(current, day)) > 0) bump();
      } catch {
        // 決められなかったときは何も書かれていない。次に開いたときにもう一度試す
      }
    },
    [bump],
  );

  // アプリを開いたとき・日付が変わったとき
  useEffect(() => {
    if (!ready) return;
    void runRecurring(today).then(() => runBudgets(today, settings));
  }, [ready, today, settings, runRecurring, runBudgets]);

  // 画面に戻ったとき・開いたまま日付が変わったとき
  useEffect(() => {
    const refresh = () => {
      const day = todayKey();
      setToday(day);
      if (document.visibilityState === "visible") void runRecurring(day).then(() => runBudgets(day, settingsRef.current));
    };
    document.addEventListener("visibilitychange", refresh);
    const timer = window.setInterval(() => setToday(todayKey()), 60_000);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.clearInterval(timer);
    };
  }, [runRecurring, runBudgets]);

  // 明細の行の「(毎月)」の材料
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    loadRecurringLabels()
      .then((m) => !cancelled && setRecurringLabels(m))
      .catch(() => undefined);
    // 明細の行のタグの名前（v3.0.0）
    loadActiveTags()
      .then((t) => !cancelled && setTagDefs(t))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [ready, dataVersion, showSettings]);

  const updateSettings = async (input: Settings) => {
    const next = await withWeekSurplus(input);
    await saveSettings(next);
    setSettings(next);
    if (next.simpleMode) setTab((current) => current === "outlook" ? "home" : current);
  };

  const entryOverlay = entry && (
    <div className="screen-overlay">
      <EntryView
        key={entryKey(entry)}
        mode={entry}
        simpleMode={settings.simpleMode === true}
        today={today}
        showToast={showToast}
        onChanged={bump}
        onClose={() => setEntry(null)}
        onOpenPayroll={openPayroll}
        onOpenSettings={openSettings}
        version={dataVersion}
      />
    </div>
  );

  const payrollOverlay = payroll && (
    <div className="screen-overlay">
      <PayrollEntryView
        key={`${payroll.payrollId ?? "pick"}-${payroll.batchId ?? "new"}`}
        payrollId={payroll.payrollId}
        batchId={payroll.batchId}
        today={today}
        showToast={showToast}
        onClose={() => setPayroll(null)}
        onOpenSettings={openSettings}
        version={dataVersion}
        onSaved={(message) => {
          setPayroll(null);
          bump();
          showToast(message);
        }}
      />
    </div>
  );
  // 設定は、いま開いている画面（タブ・入力・給料明細）の上に重ねる。閉じるといまの画面にそのまま戻る
  const settingsOverlay = showSettings && (
    <div className="screen-overlay settings-overlay">
      <SettingsView
        key={JSON.stringify(settingsTarget)}
        settings={settings}
        initialTarget={settingsTarget}
        notify={showToast}
        persistence={persistence}
        onPersistenceChange={setPersistence}
        onSettingsChange={updateSettings}
        onClose={() => {
          setShowSettings(false);
          setSettingsTarget(null);
          bump();
        }}
      />
    </div>
  );
  const searchOverlay = searching && (
    <div className="screen-overlay">
      <SearchView today={today} version={dataVersion} onBack={() => setSearching(false)} onEdit={openEdit} onChanged={bump} />
    </div>
  );
  const favoritesOverlay = favorites && (
    <div className="screen-overlay">
      <FavoritesView
        showToast={showToast}
        onClose={() => setFavorites(null)}
        onPick={(template) => {
          setFavorites(null);
          openEntry({ kind: "new", date: today, template, from: { range: favorites.range } });
        }}
      />
    </div>
  );
  const overlays = (
    <>
      {searchOverlay}
      {favoritesOverlay}
      {entryOverlay}
      {payrollOverlay}
      {settingsOverlay}
    </>
  );

  const body = (() => {
    const tabBar = <TabBar current={tab} onSelect={(next) => {
      if (entry || payroll || showSettings || searching || favorites || document.querySelector('[role="dialog"],[role="alertdialog"]')) return;
      if (next !== tab) selectTab(next);
      else if (tab === "summary" && summaryRoot.current) summaryRoot.current();
      else reselect();
    }} simpleMode={settings.simpleMode === true} />;

    if (tab === "assets") {
      return (
        <AssetsView
          tabBar={tabBar}
          today={today}
          version={dataVersion}
          top={top}
          onOpenSettingsTo={openSettings}
          openAccountId={assetsOpenId}
          onEdit={openEdit}
          onOpenEntry={openEntry}
          overlay={overlays}
          onChanged={bump}
        />
      );
    }

    if (tab === "entries") {
      return (
        <div className="app">
          <EntriesView tabBar={tabBar} today={today} weekStart={settings.weekStart} version={dataVersion} top={top} onAdd={openNew} onEdit={openEdit} onChanged={bump} />
          {overlays}
        </div>
      );
    }

    if (tab === "home") {
      return (
        <div className="app">
          <HomeView
            tabBar={tabBar}
            today={today}
            version={dataVersion}
            settings={settings}
            top={top}
            onOpenSettings={() => openSettings()}
            onOpenSettingsTo={openSettings}
            onSettingsChange={updateSettings}
            onAdd={openNew}
            onEdit={openEdit}
            onOpenEntry={openEntry}
            onOpenPayroll={(payrollId) => openPayroll({ payrollId })}
            onGoEntries={() => setTab("entries")}
            onGoAssets={() => setTab("assets")}
            onGoCategories={() => openSettings({ page: "categories", kind: "expense" })}
            onGoSummary={() => {
              setSummaryFocus("subscription");
              setTab("summary");
            }}
            onGoAccount={(id) => {
              setAssetsOpenId(id);
              setTab("assets");
            }}
            onChanged={bump}
          />
          {overlays}
        </div>
      );
    }

    if (tab === "outlook") {
      return (
        <div className="app">
          <OutlookView tabBar={tabBar} today={today} version={dataVersion} settings={settings} top={top} onAdd={openNew} onOpenEntry={openEntry} onChanged={bump} />
          {overlays}
        </div>
      );
    }

    return (
      <div className="app">
        <SummaryView returnToList={summaryRoot} tabBar={tabBar} today={today} weekStart={settings.weekStart} settings={settings} version={dataVersion} focus={summaryFocus} top={top} onOpenEntry={openEntry} onOpenSettingsTo={openSettings} onSettingsChange={updateSettings} onEdit={openEdit} onRecordSubscriptionExpense={(content, amount) => openEntry({ kind: "new", date: today, type: "expense", prefill: { content, amount } })} onChanged={bump} />
        {overlays}
      </div>
    );
  })();

  return (
    <RecurringLabelsContext.Provider value={recurringLabels}>
      <TagDefsContext.Provider value={tagDefs}>
        <RecordingFieldsContext.Provider value={settings.recordingFields ?? {}}>
          {loadError && (
            <p className="notice danger app-error" role="alert">
              {loadError}
            </p>
          )}
          {body}
          {toast}
        </RecordingFieldsContext.Provider>
      </TagDefsContext.Provider>
    </RecurringLabelsContext.Provider>
  );
}
