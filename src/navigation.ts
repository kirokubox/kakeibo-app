import { useLayoutEffect, useRef, useState } from "react";

// 閲覧条件だけを起動中に保持する。入力・個人データは履歴に渡さない。
const reloading = typeof window !== "undefined" && (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming)?.type === "reload";
const filters = new Map<string, unknown>(reloading ? Object.entries(history.state?.display ?? {}) : []);
// 再読込で復元するのは表示期間・種類などの選択値のみ。検索語や記録本体は含めない。
// 今日・今月を表示中の値は履歴に固定せず、再起動時の初期値を使う。
const relativeKeys = new Set<string>();
function displayState() {
  return Object.fromEntries([...filters].filter(([key]) => key !== "assetSelection" && !relativeKeys.has(key)));
}
export function useListState<T>(key: string, initial: T | (() => T), relativeTo?: T | ((value: T) => boolean)) {
  const state = useState<T>(() => filters.has(key) ? filters.get(key) as T :
    typeof initial === "function" ? (initial as () => T)() : initial);
  useLayoutEffect(() => {
    filters.set(key, state[0]);
    if (typeof relativeTo === "function" ? (relativeTo as (value: T) => boolean)(state[0]) : relativeTo !== undefined && state[0] === relativeTo) relativeKeys.add(key);
    else relativeKeys.delete(key);
    history.replaceState({ ...history.state, display: displayState() }, "");
  }, [key, state[0]]);
  return state;
}

export function restoredTab<T extends string>(tabs: readonly T[], fallback: T): T {
  const current = history.state?.readingTab;
  return reloading
    && tabs.includes(current) ? current : fallback;
}

// 既存の閉じる・破棄確認を通す。背面の操作には触らない。
function backAction(): HTMLElement | null {
  const layers = document.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"],.photo-overlay,.menu-backdrop');
  const layer = layers[layers.length - 1];
  if (layer) {
    return layer.querySelector<HTMLElement>('[data-dismiss],button[aria-label="閉じる"],button[aria-label="戻る"],button[aria-label="表紙を閉じる"],button[aria-label="写真を閉じる"]')
      ?? layer;
  }
  const controls = document.querySelectorAll<HTMLElement>('button[aria-label="戻る"],[data-page-back]');
  return controls[controls.length - 1] ?? null;
}

function scroller() {
  return document.querySelector<HTMLElement>("main.content, .app > .scroll") ?? document.documentElement;
}

export function useNavigation(page: string, home: (() => void) | null, readingTab = page) {
  const latest = useRef(home);
  const currentTab = useRef(readingTab);
  const positions = useRef(new Map<string, number>());
  const sync = useRef(() => {});
  useLayoutEffect(() => {
    latest.current = home;
    currentTab.current = readingTab;
    if (history.state?.readingTab !== readingTab)
      history.replaceState({ ...history.state, readingTab }, "");
    sync.current();
  });

  useLayoutEffect(() => {
    const el = scroller();
    const target = positions.current.get(page) ?? (page === "calendar" ? el.scrollTop : 0);
    const restore = () => { el.scrollTop = target; };
    restore();
    // 一覧のデータが非同期で届く場合だけ、描画後に再試行する。
    const observer = new MutationObserver(() => {
      restore();
      if (el.scrollTop >= target - 1) stop();
    });
    const stop = () => {
      observer.disconnect();
      el.removeEventListener("load", onLoad, true);
    };
    const onLoad = () => {
      restore();
      if (el.scrollTop >= target - 1) stop();
    };
    if (el.scrollTop < target - 1) {
      observer.observe(el, { childList: true, subtree: true });
      el.addEventListener("load", onLoad, true);
    }
    const remember = () => {
      if (el.isConnected) positions.current.set(page, el.scrollTop);
    };
    const capture = () => { stop(); remember(); };
    window.addEventListener("pointerdown", capture, true);
    window.addEventListener("wheel", stop, true);
    window.addEventListener("touchstart", stop, true);
    window.addEventListener("keydown", capture, true);
    window.addEventListener("scroll", remember, true);
    return () => {
      stop();
      window.removeEventListener("pointerdown", capture, true);
      window.removeEventListener("wheel", stop, true);
      window.removeEventListener("touchstart", stop, true);
      window.removeEventListener("keydown", capture, true);
      window.removeEventListener("scroll", remember, true);
    };
  }, [page]);

  useLayoutEffect(() => {
    // アプリ内で戻れる間だけ履歴を1件確保。保存後のフォームを履歴から再生成しない。
    let removing = false;
    const warned = new WeakSet<HTMLElement>();
    const reconcile = () => {
      if (removing) return;
      const action = backAction();
      const missing = action && !(action instanceof HTMLButtonElement) && !action.classList.contains("menu-backdrop");
      if (missing && !warned.has(action)) {
        warned.add(action);
        console.warn("戻る操作が未登録のダイアログです");
      }
      // 閉じ方が不明なときは背面の操作を起動せず、履歴を積み直し続けない。
      const needed = !missing && (!!latest.current || !!action);
      if (needed && !history.state?.appBack) history.pushState({ ...history.state, appBack: true }, "");
      if (!needed && history.state?.appBack) { removing = true; history.back(); }
    };
    const pop = () => {
      if (!removing && !history.state?.appBack) {
        const action = backAction();
        if (action) {
          if (action instanceof HTMLButtonElement || action.classList.contains("menu-backdrop")) action.click();
        } else latest.current?.();
      }
      history.replaceState({ ...history.state, readingTab: currentTab.current, display: displayState() }, "");
      removing = false;
      queueMicrotask(reconcile);
    };
    sync.current = reconcile;
    reconcile();
    const changes = new MutationObserver(reconcile);
    changes.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-label"] });
    window.addEventListener("popstate", pop);
    // 入力したかだけでなく、入力前の値に戻したかも欄ごとに判定する。
    const initialValues = new WeakMap<HTMLInputElement | HTMLTextAreaElement, string>();
    const markEdited = (event: Event) => {
      const field = event.target;
      if (field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && ["text","number"].includes(field.type))) {
        const layer = field.closest('[role="dialog"],.screen-overlay:not(:has(.entry-screen))');
        if (!layer) return;
        if (!initialValues.has(field)) initialValues.set(field, field.defaultValue);
        field.toggleAttribute("data-input-changed", field.value !== initialValues.get(field));
        layer.toggleAttribute("data-edited", !!layer.querySelector("[data-input-changed]"));
      }
    };
    document.addEventListener("input", markEdited, true);
    const protect = (event: BeforeUnloadEvent) => {
      if (document.querySelector('[data-unsaved="true"],[data-edited]')) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener("beforeunload", protect);
    const previous = history.scrollRestoration;
    history.scrollRestoration = "manual";
    return () => {
      changes.disconnect();
      document.removeEventListener("input", markEdited, true);
      window.removeEventListener("beforeunload", protect);
      window.removeEventListener("popstate", pop);
      history.scrollRestoration = previous;
      sync.current = () => {};
    };
  }, []);

  return () => {
    const action = backAction();
    if (action instanceof HTMLButtonElement || action?.classList.contains("menu-backdrop")) action.click();
    else if (!action) scroller().scrollTo({ top: 0, behavior: "smooth" });
  };
}
