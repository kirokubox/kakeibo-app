import { RecordingFieldsContext } from "./recordingFields";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { applyPlannedChoice, undoPlannedChange } from "./plannedStore";
import type { PlannedChange, PlannedChoice } from "./plannedStore";
import { AccountPanel } from "./AccountPanel";
import { AmountPad } from "./AmountPad";
import { evaluate, formatExpr, pressKey, startPad } from "./calculator";
import type { PadKey, PadState } from "./calculator";
import { CategoryPanel } from "./CategoryPanel";
import { AccountEditHost } from "./AccountEditHost";
import { BottomSheet, ChoiceSheet, ConfirmSheet } from "./BottomSheet";
import { isRefundCategory, refundCandidates, refundableOf } from "./refundLogic";
import { syncRefundStore } from "./refundStore";
import { ReserveEditor } from "./ReserveEditor";
import type { SettingsTarget } from "./settingsTarget";
import { RecurrenceSheet, RepeatFields } from "./RecurrenceSheet";
import { formatDateJa, formatMonthJa, isLocalDate, nowIso } from "./dateUtils";
import {
  applyHint,
  categoryNames,
  checkDraft,
  continueDraft,
  copyDraft,
  draftFromTransaction,
  draftToTemplate,
  draftToTransaction,
  emptyDraft,
  kindOf,
  nextFavoriteOrder,
  recallFavorite,
  selectableAccounts,
  selectableCategoryGroups,
  toggleTagId,
  usageHint,
  isCategorySelectable,
} from "./entryLogic";
import type { EntryDraft, EntryType, MissingField } from "./entryLogic";
import { FavoritesView } from "./FavoritesView";
import { Icon } from "./Icon";
import { KebabMenu } from "./KebabMenu";
import { PREF_LAST_ACCOUNT, readPref, writePref } from "./localPrefs";
import { formatYen } from "./money";
import { OutstandingPicker } from "./OutstandingView";
import { shortDate } from "./periodLogic";
import { ReimburseSheet } from "./ReimburseSheet";
import { applyReimbFields, checkReimbWithin, isSettleCategory, outstandingGroups, overReturn, remainingFor } from "./reimburseLogic";
import type { OutstandingItem, Reimb } from "./reimburseLogic";
import { getReimburseSet } from "./reimburseStore";
import { ReservePicker } from "./ReservePicker";
import { afterSpendOffer, balanceOf, newMove, overflowOf, planSpendRestore, planSpendSync, RESERVE_LABEL } from "./reserveLogic";
import { linkedOpenPlanned, plannedAfterPayment } from "./plannedLogic";
import { PlannedPaySheet } from "./PlannedPaySheet";
import {
  applyRepeatEdit,
  buildRecurring,
  defaultRepeat,
  endRecurringToday,
  recurringToRepeat,
  repeatLabel,
  shouldClearEstimated,
  similarRecurrings,
  templateAsTransaction,
  validateRepeat,
} from "./recurrence";
import type { RepeatDraft } from "./recurrence";
import { generateDueRecurrings } from "./recurringStore";
import { getAll, newBase, saveRecord, saveStores, softDelete } from "./storage";
import { getSuggestIndex, noteTransactionChanged } from "./suggestStore";
import { currentWord, lastUsageOf, replaceCurrentWord, suggestContents, suggestMemoWords } from "./suggestLogic";
import type { SuggestIndex } from "./suggestLogic";
import type { ShowToast, ToastAction } from "./Toast";
import {
  applyTransferHint,
  cardTransferContents,
  checkTransferDraft,
  continueTransferDraft,
  copyTransferDraft,
  emptyTransferDraft,
  feeOf,
  mergeTransferSuggestions,
  recallTransferFavorite,
  swapTransferAccounts,
  toEntryDraftFromTransfer,
  toTransferDraft,
  transferFromTransaction,
  transferToTemplate,
  transferToTransaction,
  transferUsageHint,
} from "./transferLogic";
import type { TransferDraft, TransferFocus, TransferMissing } from "./transferLogic";
import { inRange } from "./periodLogic";
import type { DateRange } from "./periodLogic";
import type { Account, Category, Favorite, Id, PlannedExpense, Recurring, Reserve, ReserveMove, TagDef, Transaction, TransactionTemplate } from "./types";
import { activeTags, canTag, newTagDef } from "./tagLogic";
import { TagNameSheet } from "./TagNameSheet";
import { TEXT_MAX } from "./textLimits";

export type EntryMode =
  | {
      kind: "new";
      date: string;
      type?: EntryType;
      transfer?: { draft: TransferDraft; focus: TransferFocus };
      /** 内容・金額・資産を入れた状態で開く（カードの明細CSVの「支出として入れる」） */
      prefill?: { content?: string; amount?: number; accountId?: Id; reserveId?: Id; categoryId?: Id; settlesTxId?: Id };
      /** 予定出費の「払った」から開いたとき（v1.2.0）。保存したら、この予定出費をその明細で済みにする */
      plannedId?: Id;
      /** よく使う入力を選んで開いたとき（主要タブの右上の★）。資産・分類を読み込んでから入れる（v4.8.0） */
      template?: TransactionTemplate;
      /** 開いた場所から引き継ぐもの（v4.8.0） */
      from?: {
        /** 大分類の詳細から：分類選びでこの大分類を開いておく */
        categoryParentId?: Id;
        /** カードの詳細から：振替に変えたときだけ、このカードを入金側にする */
        cardId?: Id;
        /** 表示中の期間：この外の日付で保存したら、保存した日を知らせる */
        range?: DateRange;
      };
    }
  | { kind: "edit"; tx: Transaction }
  | { kind: "copy"; tx: Transaction; today: string }
  /** 繰り返しの編集（設定の「繰り返し」から）。保存すると、これから作る分だけが変わる */
  | { kind: "recurring"; rec: Recurring }
  /** 繰り返しの追加（設定の「繰り返し」の右上の「追加」から）。日付の行は「開始日」（初期値は今日）。保存しても1回目の明細は作らない */
  | { kind: "recurringNew" }
  /** よく使う入力の追加（よく使う入力の一覧の右上の「追加」から）。日付・繰り返しの行はない */
  | { kind: "favoriteNew" }
  /** よく使う入力のひな形の編集（一覧の︙の「編集」から） */
  | { kind: "favoriteEdit"; fav: Favorite };

/** 画面を作り直す目印（別の対象を開いたとき、入力中の状態を持ち越さない） */
export function entryKey(mode: EntryMode): string {
  switch (mode.kind) {
    case "new":
      return `new-${mode.date}-${mode.transfer ? "t" : ""}-${mode.prefill?.content ?? ""}-${mode.prefill?.amount ?? ""}-${mode.prefill?.settlesTxId ?? ""}`;
    case "recurring":
      return `rec-${mode.rec.id}`;
    case "recurringNew":
      return "rec-new";
    case "favoriteNew":
      return "fav-new";
    case "favoriteEdit":
      return `fav-${mode.fav.id}`;
    default:
      return `${mode.kind}-${mode.tx.id}`;
  }
}

interface Props {
  mode: EntryMode;
  simpleMode?: boolean;
  today: string;
  showToast: ShowToast;
  /** 保存・削除・元に戻すのあと（一覧を読み直してもらう） */
  onChanged: () => void;
  onClose: () => void;
  /** 給料明細の入力を開く（︙の「給料明細から入力」と、給料明細の一部の明細から）。渡さなければ項目を出さない */
  onOpenPayroll?: (target: { payrollId?: Id; batchId?: Id }) => void;
  /** 設定の中の画面を開く（分類の追加・編集、繰り返しの編集）。入力の途中の内容は残したまま重ねて開く。渡さなければ項目を出さない（v1.9.0） */
  onOpenSettings?: (target: SettingsTarget) => void;
  /** 設定から戻ったあとなどに増える。変わったら資産・分類・取り置きを読み直す（入力中の内容は変えない） */
  version?: number;
}

/** account = 資産（振替では出金）、to = 振替の入金、fee = 振替の手数料 */
type Panel = "account" | "to" | "category" | "amount" | "fee" | null;
type Sheet = null | "discard" | "delete" | "favorites" | "reimb" | "settle" | "refund" | "repeat" | "deleteRec" | "reserve" | "similar" | "addTag";
type ErrorKey = MissingField | "to" | "reimb";


const TYPE_LABELS: Record<EntryType, string> = { income: "収入", expense: "支出" };

interface FormState {
  isTransfer: boolean;
  draft: EntryDraft;
  tdraft: TransferDraft;
  reimb: Reimb | null;
  settlesTxId: Id | null;
}

const NO_BASE = { id: "", createdAt: "", updatedAt: "", deletedAt: null };

function initialState(mode: EntryMode, today: string): FormState {
  if (mode.kind === "recurringNew" || mode.kind === "favoriteNew") {
    return { isTransfer: false, draft: emptyDraft("expense", today), tdraft: emptyTransferDraft(today), reimb: null, settlesTxId: null };
  }
  if (mode.kind === "recurring" || mode.kind === "favoriteEdit") {
    // 繰り返し・よく使う入力のひな形を、普通の入力と同じ形の下書きにして開く
    const date = mode.kind === "recurring" ? mode.rec.startDate : today;
    const t = templateAsTransaction(mode.kind === "recurring" ? mode.rec.template : mode.fav.template, date, NO_BASE);
    if (t.type === "transfer") {
      return { isTransfer: true, draft: emptyDraft("expense", date), tdraft: transferFromTransaction(t) ?? emptyTransferDraft(date), reimb: null, settlesTxId: null };
    }
    return { isTransfer: false, draft: draftFromTransaction(t) ?? emptyDraft("expense", date), tdraft: emptyTransferDraft(date), reimb: null, settlesTxId: null };
  }
  if (mode.kind === "new") {
    return {
      isTransfer: !!mode.transfer,
      draft: {
        ...emptyDraft(mode.type ?? "expense", mode.date),
        ...(mode.prefill?.content !== undefined ? { content: mode.prefill.content } : {}),
        ...(mode.prefill?.amount !== undefined ? { amount: mode.prefill.amount } : {}),
        ...(mode.prefill?.accountId !== undefined ? { accountId: mode.prefill.accountId } : {}),
        ...(mode.prefill?.categoryId !== undefined ? { categoryId: mode.prefill.categoryId } : {}),
      },
      tdraft: mode.transfer ? mode.transfer.draft : emptyTransferDraft(mode.date),
      reimb: null,
      // 未回収の立替の「返ってきた」から開いたとき（v1.4.0）：返金した立替を選んだ状態にする
      settlesTxId: mode.prefill?.settlesTxId ?? null,
    };
  }
  const date = mode.kind === "copy" ? mode.today : mode.tx.date;
  const t = mode.tx;
  if (t.type === "transfer") {
    const td = mode.kind === "edit" ? transferFromTransaction(t) : copyTransferDraft(t, mode.today);
    return { isTransfer: true, draft: emptyDraft("expense", date), tdraft: td ?? emptyTransferDraft(date), reimb: null, settlesTxId: null };
  }
  const d = mode.kind === "edit" ? draftFromTransaction(t) : copyDraft(t, mode.today);
  return {
    isTransfer: false,
    draft: d ?? emptyDraft("expense", date),
    tdraft: emptyTransferDraft(date),
    reimb: t.type === "expense" && t.reimbursement ? { counterparty: t.reimbursement.counterparty, amount: t.reimbursement.amount } : null,
    // コピーのときは、返金が指す立替までは引き継がない
    settlesTxId: mode.kind === "edit" && t.type === "income" && t.settles ? t.settles.txId : null,
  };
}

/** 「元に戻す」：明細と、目的別のお金の配分を、直す（消す）前のまま戻す（v4.9.0。今の残高から配分し直さない） */
async function restoreTransaction(tx: Transaction, movesBefore: readonly ReserveMove[]): Promise<Transaction> {
  const [current, reserves] = await Promise.all([getAll("reserveMoves"), getAll("reserves")]);
  const closed = new Set(reserves.filter((r) => r.closedAt).map((r) => r.id));
  const now = nowIso();
  await saveStores({ transactions: [tx], reserveMoves: planSpendRestore(tx, movesBefore, current, now, closed) });
  return { ...tx, updatedAt: now };
}

/** 入力画面（収入・支出・振替）。新規・編集・コピー */
export function EntryView({ mode, today, simpleMode = false, showToast, onChanged, onClose, onOpenPayroll, onOpenSettings, version = 0 }: Props) {
  const from = mode.kind === "new" ? mode.from : undefined;
  /** 分類の詳細から引き継いだ分類（続ける間も残す） */
  const keptCategoryId = from && mode.kind === "new" ? mode.prefill?.categoryId : undefined;
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  /** 自分で作るタグ（v3.0.0） */
  const [tagDefs, setTagDefs] = useState<TagDef[]>([]);
  const [index, setIndex] = useState<SuggestIndex | null>(null);
  const [existing, setExisting] = useState<Transaction | undefined>(mode.kind === "edit" ? mode.tx : undefined);
  const [init] = useState(() => initialState(mode, today));
  const [isTransfer, setIsTransfer] = useState(init.isTransfer);
  const [draft, setDraft] = useState<EntryDraft>(init.draft);
  const [tdraft, setTdraft] = useState<TransferDraft>(init.tdraft);
  const [reimb, setReimb] = useState<Reimb | null>(init.reimb);
  const [settlesTxId, setSettlesTxId] = useState<Id | null>(init.settlesTxId);
  const [reimburseSet, setReimburseSet] = useState<Transaction[]>([]);
  // 返品・キャンセルの返金が指す支出（v3.9.0）。コピーでは引き継がない
  const initialRefundsTxId = mode.kind === "edit" && mode.tx.type === "income" && mode.tx.refunds ? mode.tx.refunds.txId : null;
  const [refundsTxId, setRefundsTxId] = useState<Id | null>(initialRefundsTxId);
  const [allTxs, setAllTxs] = useState<Transaction[] | null>(null);
  // 取り置きから払う
  const [reserveId, setReserveId] = useState<Id | null>(() => (mode.kind === "edit" && mode.tx.type === "expense" ? (mode.tx.reserveId ?? null) : mode.kind === "new" ? (mode.prefill?.reserveId ?? null) : null));
  const [initialReserveId, setInitialReserveId] = useState<Id | null>(() => (mode.kind === "edit" && mode.tx.type === "expense" ? (mode.tx.reserveId ?? null) : null));
  const [reserves, setReserves] = useState<Reserve[]>([]);
  const [reserveMoves, setReserveMoves] = useState<ReserveMove[]>([]);
  const [initialJson, setInitialJson] = useState(() => JSON.stringify(init));
  const isRecMode = mode.kind === "recurring";
  /** 繰り返しの追加（開始日の行と、繰り返しの設定のカードを出す） */
  const isRecNew = mode.kind === "recurringNew";
  /** 繰り返しの設定のカードを出す画面（編集・追加） */
  const isRecLike = isRecMode || isRecNew;
  /** よく使う入力のひな形の追加・編集（日付・繰り返しの行はない） */
  const isFavMode = mode.kind === "favoriteNew" || mode.kind === "favoriteEdit";
  const initialRepeat = (): RepeatDraft | null => (mode.kind === "recurring" ? recurringToRepeat(mode.rec) : mode.kind === "recurringNew" ? defaultRepeat(today) : null);
  const [repeat, setRepeat] = useState<RepeatDraft | null>(initialRepeat);
  /** 似た繰り返しの確認（v0.19.0）：見つかった繰り返しの説明と、確かめたうえで作るか */
  const [similar, setSimilar] = useState<{ lines: string[]; andContinue: boolean } | null>(null);
  const similarOk = useRef(false);
  const [initialRepeatJson, setInitialRepeatJson] = useState(() => JSON.stringify(initialRepeat()));
  /** 見込みの明細を開いたときの「実額」のチェック */
  const [actual, setActual] = useState(false);
  // 文字を打ったかは ref で持つ（state にすると、最初の1文字の input の途中で描き直しが起き、打った文字が消えていた）
  const typed = useRef(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [pad, setPad] = useState<PadState>({ expr: "", fresh: false });
  const [error, setError] = useState<ErrorKey | null>(null);
  const [shake, setShake] = useState(false);
  const [decided, setDecided] = useState<string | null>(null);
  const [contentFocused, setContentFocused] = useState(false);
  const [memoFocused, setMemoFocused] = useState(false);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [refundQuery, setRefundQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [lastAccountId, setLastAccountId] = useState<Id | null>(() => readPref(PREF_LAST_ACCOUNT));
  const [loadError, setLoadError] = useState("");
  /** 資産の編集：選ぶ（どの資産か）／編集中（id が null なら追加）。取り置きの追加 */
  const [accountEdit, setAccountEdit] = useState<null | "pick" | { id: Id | null }>(null);
  const [reserveAdd, setReserveAdd] = useState(false);
  /** 払ったあと、予定出費をどうするか聞いているところ（v4.9.0）。答えるまで保存の続きを待つ */
  const [plannedAsk, setPlannedAsk] = useState<{ candidates: PlannedExpense[]; paid: number; answer: (a: { planned: PlannedExpense; choice: PlannedChoice } | null) => void } | null>(null);
  /** 「払った」で開いた予定は、1件目の保存だけに効く（「続ける」の2件目を同じ予定の支払いにしない） */
  const plannedUsed = useRef(false);

  const contentRef = useRef<HTMLInputElement>(null);
  const memoRef = useRef<HTMLTextAreaElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<Record<string, HTMLElement | null>>({});
  const shakeTimer = useRef<number | undefined>(undefined);

  const source = isRecLike ? "recurring" : (existing?.source ?? "manual");
  const isEdit = existing !== undefined;

  // 資産・分類・候補の集計を読む
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [a, c, rs, rm, tg] = await Promise.all([getAll("accounts"), getAll("categories"), getAll("reserves"), getAll("reserveMoves"), getAll("tags")]);
        if (cancelled) return;
        setAccounts(a);
        setCategories(c);
        setTagDefs(tg);
        setReserves(rs);
        setReserveMoves(rm);
        if (mode.kind === "recurringNew" || mode.kind === "favoriteNew") {
          setPanel("account");
        } else if (mode.kind === "new" && mode.template) {
          applyTemplate(mode.template, init.draft, mode.date, a, c);
        } else if (mode.kind === "new") {
          // 新規で開いたら、すぐ資産のパネル。カードの引き落としなどで用意された振替は、そのフォーカスへ
          const focus = mode.transfer?.focus;
          if (focus === "amount") {
            setPad(startPad(init.tdraft.amount));
            setPanel("amount");
          } else if (focus === "to") setPanel("to");
          else setPanel(mode.prefill?.accountId ? "category" : "account");
        }
      } catch (e) {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : "データを開けませんでした");
      }
    })();
    getSuggestIndex()
      .then((i) => !cancelled && setIndex(i))
      .catch(() => undefined);
    getReimburseSet()
      .then((r) => !cancelled && setReimburseSet(r))
      .catch(() => undefined);
    return () => {
      cancelled = true;
      window.clearTimeout(shakeTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 資産・分類・取り置きだけを読み直す（入力中の内容・開いているパネルは変えない） */
  const reloadLists = useCallback(async () => {
    try {
      const [a, c, rs, rm, tg] = await Promise.all([getAll("accounts"), getAll("categories"), getAll("reserves"), getAll("reserveMoves"), getAll("tags")]);
      setAccounts(a);
      setCategories(c);
      setTagDefs(tg);
      setReserves(rs);
      setReserveMoves(rm);
    } catch {
      // 読み直せなくても、いまの画面の入力は残す
    }
  }, []);
  const loadedVersion = useRef(version);
  useEffect(() => {
    if (loadedVersion.current === version) return;
    loadedVersion.current = version;
    void reloadLists();
  }, [version, reloadLists]);

  // パネルを開いたとき、入力中の行が隠れない位置までずらす
  useEffect(() => {
    if (!panel) return;
    const id = window.setTimeout(() => rowRefs.current[panel === "fee" ? "amount" : panel]?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 30);
    return () => window.clearTimeout(id);
  }, [panel]);

  // メモ欄の高さを中身に合わせる
  useEffect(() => {
    const el = memoRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [draft.memo, tdraft.memo, isTransfer, accounts, sheet]);

  const accountList = accounts ?? [];
  const category = useMemo(() => categories.find((c) => c.id === draft.categoryId), [categories, draft.categoryId]);
  const names = categoryNames(categories, draft.categoryId);
  const account = accountList.find((a) => a.id === draft.accountId);
  const fromAccount = accountList.find((a) => a.id === tdraft.fromId);
  const toAccount = accountList.find((a) => a.id === tdraft.toId);
  // タグの行：支出なら分類（固定費も）に関係なく出す（v3.0.0）。タグが1つも無くても「＋ タグを追加」は出す
  const fields = useContext(RecordingFieldsContext);
  const showMemo = fields.memo !== false;
  const showReimbursement = fields.reimbursement !== false;
  const showTags = fields.tags !== false && !isTransfer && canTag(draft.type);
  const tagList = showTags ? activeTags(tagDefs).filter((tag) => !tag.hidden) : [];
  const dirty = JSON.stringify({ isTransfer, draft, tdraft, reimb, settlesTxId }) !== initialJson || refundsTxId !== initialRefundsTxId || JSON.stringify(repeat) !== initialRepeatJson || actual || reserveId !== initialReserveId;

  const curDate = isTransfer ? tdraft.date : draft.date;
  const curAmount = isTransfer ? tdraft.amount : draft.amount;
  // テンキーで確定する前の金額・手数料・計算途中の式も保護する。
  const padChanged = (panel === "amount" || panel === "fee")
    && pad.expr !== startPad(panel === "fee" ? tdraft.fee : curAmount).expr;
  const unsavedInput = typed.current && (dirty || padChanged);
  const curContent = isTransfer ? tdraft.content : draft.content;
  const curMemo = isTransfer ? tdraft.memo : draft.memo;

  /** 日付・内容・メモは、収入・支出と振替で同じ行。いまの形のほうへ書く */
  const patchCommon = (patch: Partial<Pick<EntryDraft, "date" | "content" | "memo">>) => {
    if (isTransfer) setTdraft((d) => ({ ...d, ...patch }));
    else setDraft((d) => ({ ...d, ...patch }));
  };

  const entryHint = useMemo(() => {
    if (isTransfer || !index || decided === null || decided === "" || decided !== draft.content.trim()) return null;
    return usageHint(lastUsageOf(index, draft.type, decided), draft, accountList, categories);
  }, [isTransfer, index, decided, draft, accountList, categories]);

  const transferHint = useMemo(() => {
    if (!isTransfer || !index || decided === null || decided === "" || decided !== tdraft.content.trim()) return null;
    return transferUsageHint(lastUsageOf(index, "transfer", decided), tdraft, accountList);
  }, [isTransfer, index, decided, tdraft, accountList]);

  const contentSuggestions = useMemo(() => {
    if (!index || !contentFocused) return [];
    if (isTransfer) {
      const past = suggestContents(index, "transfer", tdraft.content, today, null);
      if (tdraft.content.trim() !== "") return past;
      return mergeTransferSuggestions(cardTransferContents(accountList, tdraft.fromId, tdraft.toId), past, 8);
    }
    return suggestContents(index, draft.type, draft.content, today, draft.categoryId);
  }, [index, contentFocused, isTransfer, tdraft.content, tdraft.fromId, tdraft.toId, accountList, draft.type, draft.content, draft.categoryId, today]);
  const memoSuggestions = useMemo(() => (index && memoFocused && !isTransfer ? suggestMemoWords(index, curMemo) : []), [index, memoFocused, isTransfer, curMemo]);

  const hintLabel = useMemo(() => {
    if (transferHint) {
      const f = accountList.find((x) => x.id === transferHint.fromId);
      const t = accountList.find((x) => x.id === transferHint.toId);
      return `${f?.name ?? ""} → ${t?.name ?? ""}`;
    }
    if (!entryHint) return "";
    const n = categoryNames(categories, entryHint.categoryId);
    const a = accountList.find((x) => x.id === entryHint.accountId);
    const tagNames = activeTags(tagDefs).filter((t) => entryHint.tagIds.includes(t.id)).map((t) => t.name);
    const parts = [n ? (n.child ? `${n.parent}＞${n.child}` : n.parent) : "", a?.name ?? "", ...tagNames].filter(Boolean);
    return parts.join("・");
  }, [entryHint, transferHint, categories, accountList, tagDefs]);
  const hasHint = isTransfer ? !!transferHint : !!entryHint;

  // 返金の入力：選んだ立替の残り（編集中の返金自身は数えない）
  const settleRow = !isTransfer && draft.type === "income" && isSettleCategory(draft.categoryId);
  const settleTarget = settlesTxId ? reimburseSet.find((t) => t.id === settlesTxId) : undefined;
  const settleRemaining = settlesTxId ? remainingFor(settlesTxId, reimburseSet, existing?.id) : null;
  const settleOver = settleRow ? overReturn(draft.amount, settleRemaining) : 0;

  // 返品・キャンセルの返金（v3.9.0）：収入「一時収入＞返金」のときに「返金した支出」の行を出す
  const refundRow = !isTransfer && draft.type === "income" && isRefundCategory(draft.categoryId);
  useEffect(() => {
    if (refundRow && allTxs === null) void getAll("transactions").then(setAllTxs);
  }, [refundRow, allTxs]);
  const refundTarget = refundsTxId && allTxs ? allTxs.find((x) => x.id === refundsTxId && x.deletedAt === null && x.type === "expense") : undefined;
  const refundable = refundTarget && allTxs ? refundableOf(refundTarget, allTxs, existing?.id) : null;

  // 取り置きから払う：取り置きが1つ以上あるとき、支出の入力に出す。残高をこえる分の案内
  const openReserves = useMemo(() => reserves.filter((r) => r.deletedAt === null && !r.closedAt), [reserves]);
  const reserveChoices = useMemo(
    () => openReserves.concat(reserves.filter((r) => r.deletedAt === null && !!r.closedAt && r.id === reserveId)),
    [openReserves, reserves, reserveId],
  );
  const reserveRow = !isTransfer && !isRecLike && !isFavMode && draft.type === "expense" && (openReserves.length > 0 || reserveId !== null);
  const selectedReserve = reserveId ? reserves.find((r) => r.id === reserveId) : undefined;
  const reserveAvailable = reserveId ? balanceOf(reserveId, reserveMoves, existing?.id) : 0;
  const reserveOver = reserveRow && reserveId && draft.amount !== null ? overflowOf(draft.amount, reserveAvailable) : 0;

  // ---- パネルの出し入れと自動で次へ ----

  const openPad = (amount: number | null, target: "amount" | "fee" = "amount") => {
    setPad(startPad(amount));
    setPanel(target);
  };

  /** 金額（手数料）のテンキーに打ちかけの式があれば、計算できるときだけ入れる。入れたあとの下書きを返す */
  const commitPad = (): { d: EntryDraft; t: TransferDraft } => {
    if (panel !== "amount" && panel !== "fee") return { d: draft, t: tdraft };
    const r = evaluate(pad.expr);
    if (!r.ok) return { d: draft, t: tdraft };
    if (panel === "fee") {
      const t = { ...tdraft, fee: r.value };
      setTdraft(t);
      return { d: draft, t };
    }
    if (isTransfer) {
      const t = { ...tdraft, amount: r.value };
      setTdraft(t);
      return { d: draft, t };
    }
    const d = { ...draft, amount: r.value };
    setDraft(d);
    return { d, t: tdraft };
  };

  const openPanel = (next: Exclude<Panel, null>) => {
    if (panel === next) return;
    const { d, t } = commitPad();
    if (next === "amount") openPad(isTransfer ? t.amount : d.amount);
    else if (next === "fee") openPad(t.fee, "fee");
    else setPanel(next);
    contentRef.current?.blur();
    memoRef.current?.blur();
  };

  const closePanel = () => {
    commitPad();
    setPanel(null);
  };

  /** 文字の欄を押したとき：候補の帯と欄を画面の上へ寄せる（下半分はキーボードに隠れるため。#28） */
  const liftToTop = (strip: string, row: string) => {
    window.setTimeout(() => (rowRefs.current[strip] ?? rowRefs.current[row])?.scrollIntoView({ block: "start", behavior: "smooth" }), 60);
  };

  const focusContent = () => {
    setPanel(null);
    window.setTimeout(() => contentRef.current?.focus(), 30);
  };

  /** 選んだ項目の次の、まだ空いている項目へ進む。金額のあとだけ内容へ（選び直しでキーボードが勝手に出ないように） */
  const advance = (from: "account" | "category" | "amount", d: EntryDraft) => {
    // 資産がまだ空なら、先に資産へ戻す（v1.1.0。本人 2026-12-01「収入に変えたら資産入力してないのに次に進むの良くない」）
    if (from !== "account" && !d.accountId) return openPanel("account");
    if (from === "account" && !d.categoryId) return openPanel("category");
    if ((from === "account" || from === "category") && d.amount === null) return openPad(d.amount);
    if (from === "amount" && d.content.trim() === "") return focusContent();
    setPanel(null);
  };

  /** 振替：出金 → 入金 → 金額 → 内容 */
  const advanceTransfer = (from: "account" | "to" | "amount", t: TransferDraft) => {
    if (from === "account" && !t.toId) return openPanel("to");
    if ((from === "account" || from === "to") && t.amount === null) return openPad(t.amount);
    if (from === "amount" && t.content.trim() === "") return focusContent();
    setPanel(null);
  };

  const selectAccount = (id: Id) => {
    setLastAccountId(id);
    if (error === "account") setError(null);
    if (isTransfer) {
      // 出金に入金と同じ資産を選んだら、入金を空にする
      const t = { ...tdraft, fromId: id, toId: tdraft.toId === id ? null : tdraft.toId };
      setTdraft(t);
      advanceTransfer("account", t);
      return;
    }
    const d = { ...draft, accountId: id };
    setDraft(d);
    advance("account", d);
  };

  const selectTo = (id: Id) => {
    const t = { ...tdraft, toId: id };
    setTdraft(t);
    if (error === "to") setError(null);
    advanceTransfer("to", t);
  };

  const selectCategory = (id: Id) => {
    const d = { ...draft, categoryId: id };
    setDraft(d);
    if (error === "category") setError(null);
    advance("category", d);
  };

  const padKey = (key: PadKey) => { typed.current = true; setPad((p) => pressKey(p, key)); };

  const finishPad = () => {
    const r = evaluate(pad.expr);
    if (!r.ok) return;
    if (panel === "fee") {
      setTdraft((t) => ({ ...t, fee: r.value }));
      setPanel(null);
      return;
    }
    if (isTransfer) {
      const t = { ...tdraft, amount: r.value };
      setTdraft(t);
      if (error === "amount") setError(null);
      advanceTransfer("amount", t);
      return;
    }
    const d = { ...draft, amount: r.value };
    setDraft(d);
    if (error === "amount") setError(null);
    advance("amount", d);
  };

  const changeType = (type: EntryType | "transfer") => {
    const { d, t } = commitPad();
    if (type === "transfer") {
      if (isTransfer) return;
      // 日付・金額・内容・メモは残す。資産は出金へ（カードの詳細から来たそのカードだけは入金へ）。分類・タグは空
      const nt = toTransferDraft(d, t, from?.cardId);
      setTdraft(nt);
      setIsTransfer(true);
      setReimb(null);
      setSettlesTxId(null);
      setDecided(null);
      setError(null);
      setPanel(nt.fromId ? "to" : "account");
    } else {
      if (!isTransfer && type === draft.type) return;
      const nd: EntryDraft = isTransfer ? toEntryDraftFromTransfer(t, type, from?.cardId) : { ...d, type, categoryId: null, tagIds: [] };
      setDraft(nd);
      setIsTransfer(false);
      if (type !== "expense") setReimb(null);
      if (type !== "income") setSettlesTxId(null);
      setDecided(null);
      setError(null);
      // 資産が空のまま分類へ飛ばない（v1.1.0）
      setPanel(nd.accountId ? "category" : "account");
    }
    contentRef.current?.blur();
    memoRef.current?.blur();
  };

  const toggleTag = (id: Id) => {
    setDraft((d) => ({ ...d, tagIds: toggleTagId(d.tagIds, id) }));
  };

  /** 「＋ タグを追加」：作って、すぐこの明細に付ける */
  const addTag = async (name: string) => {
    const def = newTagDef(name, tagDefs, newBase());
    await saveRecord("tags", def);
    setTagDefs((list) => [...list, def]);
    setDraft((d) => ({ ...d, tagIds: [...d.tagIds, def.id] }));
    setSheet(null);
  };

  const swapAccounts = () => {
    const { t } = commitPad();
    setTdraft(swapTransferAccounts(t));
    setError(null);
  };

  const clearFee = () => {
    setTdraft((t) => ({ ...t, fee: null }));
    if (panel === "fee") setPanel(null);
  };

  // 立替（支出）・返金した立替（収入）
  const decideReimb = (r: Reimb) => {
    setReimb(r);
    setSheet(null);
    if (error === "reimb") setError(null);
  };

  const pickSettle = (item: OutstandingItem) => {
    setSettlesTxId(item.tx.id);
    setSheet(null);
    const counterparty = item.tx.reimbursement?.counterparty ?? "";
    setDraft((d) => ({
      ...d,
      content: d.content.trim() === "" ? counterparty : d.content,
      amount: d.amount === null ? item.remaining : d.amount,
    }));
  };

  // ---- 保存 ----

  const rejectMissing = (field: MissingField | TransferMissing, message: string) => {
    if (field === "from" || field === "account") {
      setError("account");
      openPanel("account");
    } else if (field === "to") {
      setError("to");
      openPanel("to");
    } else if (field === "category") {
      setError("category");
      openPanel("category");
    } else if (field === "amount") {
      setError("amount");
      openPanel("amount");
    }
  };

  /** よく使う入力のひな形を保存する（追加・編集）。必須の項目はない（呼び出したときに足りない項目を選び直す） */
  const saveFavorite = async () => {
    const { d, t } = commitPad();
    const empty = isTransfer
      ? !t.fromId && !t.toId && t.amount === null && t.content.trim() === ""
      : !d.accountId && !d.categoryId && d.amount === null && d.content.trim() === "";
    if (empty) {
      showToast("先に内容を入れてください");
      return;
    }
    setSaving(true);
    try {
      const template = isTransfer ? transferToTemplate(t) : draftToTemplate(d);
      const rec: Favorite =
        mode.kind === "favoriteEdit" ? { ...mode.fav, template } : { ...newBase(), template, order: nextFavoriteOrder(await getAll("favorites")) };
      await saveRecord("favorites", rec);
      onChanged();
      showToast(mode.kind === "favoriteEdit" ? "よく使う入力を更新しました" : "よく使う入力を追加しました");
      onClose();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
    } finally {
      setSaving(false);
    }
  };

  /**
   * 1回きりの取り置きから払ったときの案内（トーストのボタン）。残りがあれば「戻して閉じる」、使い切ったら自動で閉じて「元に戻す」（v1.4.0）。
   * 前から同じ取り置きで払っていた明細を直しただけのときは出さない。
   * 自動で閉じない貯金は、使い切ったら「閉じる」を案内するだけ（v4.9.0）。まだ払う予定が結んであるときは、閉じる案内を出さない
   */
  const reserveOfferToast = async (record: Transaction): Promise<{ text: string; action: ToastAction } | null> => {
    if (record.type !== "expense" || !record.reserveId || record.reserveId === initialReserveId) return null;
    const reserve = reserves.find((r) => r.id === record.reserveId);
    if (!reserve) return null;
    const offer = afterSpendOffer(reserve, balanceOf(reserve.id, await getAll("reserveMoves")));
    if (!offer) return null;
    const done = (message: string) => {
      onChanged();
      showToast(message);
    };
    const fail = (e: unknown) => showToast(e instanceof Error ? e.message : "保存できませんでした");
    // 閉じるかどうかは、結んだ予定を全部払ってから（使い切った旧「1回きり」が自動で閉じるのは、今まで通り）
    if (offer.kind !== "close" && linkedOpenPlanned(reserve.id, await getAll("plannedExpenses")).length > 0) return null;
    if (offer.kind === "suggestClose") {
      return {
        text: `保存しました。「${reserve.name}」を使い切りました`,
        action: { label: "閉じる", onClick: () => { saveRecord("reserves", { ...reserve, closedAt: nowIso() }).then(() => done(`「${reserve.name}」を閉じました`)).catch(fail); } },
      };
    }
    if (offer.kind === "releaseClose") {
      return {
        text: `保存しました。「${reserve.name}」の残りは${formatYen(offer.balance)}`,
        action: {
          label: "戻して閉じる",
          onClick: () => {
            saveStores({
              reserveMoves: [newMove(newBase(), reserve.id, "release", offer.balance, today)],
              reserves: [{ ...reserve, closedAt: nowIso() }],
            })
              .then(() => done(`「${reserve.name}」の残りを使える額に戻して、閉じました`))
              .catch(fail);
          },
        },
      };
    }
    // 使い切った1回きりの取り置きは自動で閉じる（v1.4.0。本人と決めた。閉じ忘れで一覧が古いもので埋まらないように）。
    // 出し入れの履歴は残る。すぐなら「元に戻す」で開いたままにできる
    try {
      await saveRecord("reserves", { ...reserve, closedAt: nowIso() });
    } catch {
      return { text: `保存しました。「${reserve.name}」を使い切りました`, action: { label: "閉じる", onClick: () => { saveRecord("reserves", { ...reserve, closedAt: nowIso() }).then(() => done(`「${reserve.name}」を閉じました`)).catch(fail); } } };
    }
    return {
      text: `保存しました。「${reserve.name}」を使い切ったので閉じました`,
      action: {
        label: "元に戻す",
        onClick: () => {
          const reopened = { ...reserve };
          delete reopened.closedAt;
          saveRecord("reserves", reopened)
            .then(() => done(`「${reserve.name}」を開いたままにしました`))
            .catch(fail);
        },
      },
    };
  };

  /** 払ったあとの予定出費の扱い（v4.9.0）。書いた変更と、お知らせに足す文を返す */
  const settlePlanned = async (saved: Transaction): Promise<{ change: PlannedChange | null; toast: string }> => {
    const none = { change: null, toast: "" };
    const plannedId = mode.kind === "new" && !plannedUsed.current ? mode.plannedId : undefined;
    plannedUsed.current = true;
    try {
      const all = await getAll("plannedExpenses");
      const plan = plannedAfterPayment(saved, all, { plannedId, prevReserveId: initialReserveId });
      if (!plan) return none;
      let target: { planned: PlannedExpense; choice: PlannedChoice } | null = null;
      if (plan.kind === "done") target = { planned: plan.planned, choice: "done" }; // 予定からの全額払いは、今まで通りそのまま済みにする
      else {
        target = await new Promise((resolve) => setPlannedAsk({ candidates: plan.candidates, paid: saved.amount, answer: resolve }));
        setPlannedAsk(null);
      }
      if (!target) return none;
      const change = await applyPlannedChoice(target.planned.id, target.choice, saved, await getAll("reserves"));
      if (!change) return { change: null, toast: "・予定出費は、ほかで変わっていたのでそのままです" };
      if (target.choice === "partial") return { change, toast: `。予定は残り${formatYen(change.after.amount)}です` };
      // 目的別のお金と同じ名前（まとめて作ったもの）なら、名前をくり返さない（トーストが長くなりすぎるため。v1.4.0）
      const sameName = saved.type === "expense" && saved.reserveId !== undefined && reserves.some((r) => r.id === saved.reserveId && r.name === change.before.name);
      return { change, toast: (sameName ? "。予定出費も済みにしました" : `・「${change.before.name}」を済みにしました`) + (change.next ? `。次は${formatMonthJa(change.next.month)}の予定出費` : "") };
    } catch {
      setPlannedAsk(null);
      return { change: null, toast: "・予定出費は変えられませんでした（見通しで直してください）" };
    }
  };

  const save = async (andContinue: boolean) => {
    if (saving) return;
    if (isFavMode) {
      await saveFavorite();
      return;
    }
    const { d, t } = commitPad();
    let record: Transaction;
    if (isTransfer) {
      const check = checkTransferDraft(t);
      if (!check.ok) {
        rejectMissing(check.field, check.message);
        return;
      }
      record = transferToTransaction(t, newBase(), existing);
      delete record.reserveId;
    } else {
      const check = checkDraft(d, categories, source);
      if (!check.ok) {
        rejectMissing(check.field, check.message);
        return;
      }
      const reimbProblem = d.type === "expense" ? checkReimbWithin(d.amount, reimb) : null;
      if (reimbProblem) {
        setError("reimb");
        showToast(reimbProblem);
        rowRefs.current.reimb?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return;
      }
      record = applyReimbFields(draftToTransaction(d, categories, newBase(), existing), reimb, settlesTxId);
      // 返品・キャンセルの返金（v3.9.0）。まだ返っていない額より多い返金も保存できる（超えた分はふつうの収入。v4.0.0）
      if (refundRow && refundsTxId) {
        record.refunds = { txId: refundsTxId };
      } else delete record.refunds;
      delete record.refunded; // 支出の返ってきた額は、保存のあとにそろえる
      if (reserveId && d.type === "expense") record.reserveId = reserveId;
      else delete record.reserveId;
    }
    if (repeat) {
      const problem = validateRepeat(repeat, mode.kind === "recurring" ? mode.rec.startDate : record.date);
      if (problem) {
        showToast(problem);
        return;
      }
    }
    // 新しく繰り返しを作るとき：似た繰り返しがあれば、作る前に一度だけ知らせる（止めない。確かめて作れる）
    const makesNewRecurring = mode.kind === "recurringNew" || (repeat !== null && mode.kind !== "recurring" && !existing?.recurringId);
    if (makesNewRecurring && !similarOk.current) {
      const template = isTransfer ? transferToTemplate(t) : draftToTemplate(d);
      const found = similarRecurrings(await getAll("recurrings"), template, today);
      if (found.length > 0) {
        const catName = (id?: Id) => {
          const c = categories.find((x) => x.id === id);
          return c ? c.name : "";
        };
        setSimilar({
          lines: found.slice(0, 3).map((r) => `${r.template.content || catName(r.template.categoryId) || "（内容なし）"}・${repeatLabel(recurringToRepeat(r))}・${formatYen(r.template.amount)}`),
          andContinue,
        });
        setSheet("similar");
        return;
      }
    }
    similarOk.current = false;
    // 見込みの明細：金額を変えた・「実額」にチェックを入れたら、見込みの印を外す
    if (existing?.estimated && shouldClearEstimated(existing.amount, record.amount, actual)) delete record.estimated;
    setSaving(true);
    try {
      const template = isTransfer ? transferToTemplate(t) : draftToTemplate(d);
      if (mode.kind === "recurring") {
        // 繰り返しの編集：これから作る分だけが変わる（作り済みの明細は変えない）
        await saveRecord("recurrings", applyRepeatEdit(mode.rec, repeat ?? recurringToRepeat(mode.rec), template));
        onChanged();
        showToast("繰り返しを更新しました");
        onClose();
        return;
      }
      if (mode.kind === "recurringNew") {
        // 繰り返しの追加：1回目の明細は作らない。開始日が今日以前なら、今日までの分を自動作成の仕組みで入れる
        await saveRecord("recurrings", buildRecurring(repeat ?? defaultRepeat(record.date), template, record.date, newBase(), false));
        let made = 0;
        try {
          made = await generateDueRecurrings(today);
        } catch {
          // 作れなかったときは、次に開いたときにもう一度試す
        }
        onChanged();
        showToast(made > 0 ? `繰り返しを追加しました（今日までの明細を${made}件入れました）` : "繰り返しを追加しました");
        onClose();
        return;
      }
      let saved: Transaction | null = null;
      let repeatToast = "";
      // 取り置きから払うなら、その支出に合わせて取り置きの「使った」を作り直す(外した・種類を変えたときは消す)
      const movesBefore = await getAll("reserveMoves");
      const spendMoves = planSpendSync(record, movesBefore, nowIso(), () => newBase(), existing);
      if (repeat) {
        // 繰り返しを作る：入力中の明細を1回目として保存する（日付が未来なら保存せず、その日が来たら自動で入る）
        const firstSaved = record.date <= today;
        const rec = buildRecurring(repeat, template, record.date, newBase(), firstSaved);
        if (firstSaved) {
          record = { ...record, recurringId: rec.id };
          await saveStores({ transactions: [record], recurrings: [rec], reserveMoves: spendMoves });
          saved = record;
          repeatToast = `（${repeatLabel(repeat)}の繰り返しを作りました）`;
        } else {
          await saveRecord("recurrings", rec);
          repeatToast = `繰り返しを作りました。${formatDateJa(record.date)}に最初の明細が入ります`;
        }
      } else {
        await saveStores({ transactions: [record], reserveMoves: spendMoves });
        saved = record;
      }
      if (saved) noteTransactionChanged(saved);
      // 返金の結びをそろえる（返金を入れた・直した・支出を直したとき。v3.9.0）
      await syncRefundStore();
      // 予定出費に結んだ支払いなら、予定の扱いを先に決める（全部払ったら済み、一部なら聞く）。閉じる案内はそのあと
      const { change: plannedChange, toast: plannedDoneToast } = saved ? await settlePlanned(saved) : { change: null, toast: "" };
      const offer = saved ? await reserveOfferToast(saved).catch(() => null) : null;
      // 見ていた期間の外に入ったときは、元の画面の数字が変わらない。保存できたことが分かるよう、日付を出す
      const where = saved && from?.range?.start && !inRange(saved.date, from.range) ? `${formatDateJa(saved.date)}に` : "";
      const fromId = isTransfer ? t.fromId : d.accountId;
      if (fromId) writePref(PREF_LAST_ACCOUNT, fromId);
      onChanged();
      if (!andContinue) {
        if (offer) showToast(`${where}${offer.text}${repeatToast}${plannedDoneToast}`, 8000, offer.action);
        else if (existing && saved && !repeat) {
          // 既存の明細・振替を直したとき（v0.15.0）：5秒のあいだ「元に戻す」で直す前の内容に戻せる（削除の元に戻すと同じ形）。
          // 戻した内容も新しい変更として書く（updatedAt は保存のたびに今になる）
          const before = existing;
          showToast(`保存しました${plannedDoneToast}`, 5000, {
            label: "元に戻す",
            onClick: () => {
              restoreTransaction(before, movesBefore)
                .then(async (restored) => {
                  noteTransactionChanged(restored);
                  if (plannedChange) await undoPlannedChange(plannedChange);
                  await syncRefundStore();
                  onChanged();
                  showToast("直す前に戻しました");
                })
                .catch((e) => showToast(e instanceof Error ? e.message : "元に戻せませんでした"));
            },
          });
        } else showToast(repeatToast && !saved ? repeatToast : `${where}保存しました${repeatToast}${plannedDoneToast}`, where || plannedDoneToast ? 5000 : undefined);
        onClose();
        return;
      }
      // 「続ける」では繰り返しを引き継がない（1件ごとに作る）
      typed.current = false;
      plannedUsed.current = true; // 予定から開いた分は1件目だけ。明細を作らなかったとき（先の日付の繰り返し）も持ち越さない
      setRepeat(null);
      setInitialRepeatJson("null");
      setActual(false);
      setExisting(undefined);
      if (isTransfer) {
        const next = continueTransferDraft(t, from?.cardId);
        setTdraft(next);
        setInitialJson(JSON.stringify({ isTransfer, draft, tdraft: next, reimb: null, settlesTxId: null }));
        setReserveId(null);
        setInitialReserveId(null);
        if (next.toId) openPad(null);
        else setPanel("to");
      } else {
        const next = continueDraft(d, keptCategoryId && isCategorySelectable(categories, keptCategoryId, kindOf(d.type)) ? keptCategoryId : null);
        setDraft(next);
        setReimb(null);
        setSettlesTxId(null);
        setRefundsTxId(null);
        setAllTxs(null);
        setReserveId(null);
        setInitialReserveId(null);
        setInitialJson(JSON.stringify({ isTransfer, draft: next, tdraft, reimb: null, settlesTxId: null }));
        if (next.categoryId) openPad(null);
        else setPanel("category");
      }
      setDecided(null);
      setError(null);
      if (offer) showToast(`${where}${offer.text}${plannedDoneToast}（続けて入力）`, 8000, offer.action);
      else showToast(`${where}保存しました${plannedDoneToast}（続けて入力）`, where || plannedDoneToast ? 5000 : undefined);
      void getReimburseSet().then(setReimburseSet);
      void getAll("reserveMoves").then(setReserveMoves);
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
    } finally {
      setSaving(false);
    }
  };

  const goBack = () => {
    if (unsavedInput) setSheet("discard");
    else onClose();
  };

  const remove = async () => {
    if (!existing) return;
    setSaving(true);
    try {
      const now = nowIso();
      const movesBefore = await getAll("reserveMoves");
      // 目的別のお金から払っていた支出なら、その「使った」も一緒に消す（1回で書き、片方だけ残らないようにする）
      const removed: Transaction = { ...existing, deletedAt: now, updatedAt: now };
      await saveStores({ transactions: [removed], reserveMoves: planSpendSync(removed, movesBefore, now, () => newBase()) });
      noteTransactionChanged(removed);
      await syncRefundStore();
      onChanged();
      const original = existing;
      showToast("削除しました", 5000, {
        label: "元に戻す",
        onClick: () => {
          restoreTransaction({ ...original, deletedAt: null }, movesBefore)
            .then(async (restored) => {
              noteTransactionChanged(restored);
              await syncRefundStore();
              onChanged();
              showToast("元に戻しました");
            })
            .catch((e) => showToast(e instanceof Error ? e.message : "元に戻せませんでした"));
        },
      });
      onClose();
    } catch (e) {
      setSheet(null);
      setSaving(false);
      showToast(e instanceof Error ? e.message : "削除できませんでした");
    }
  };

  const registerFavorite = async () => {
    const empty = isTransfer
      ? !tdraft.fromId && !tdraft.toId && tdraft.amount === null && tdraft.content.trim() === ""
      : !draft.accountId && !draft.categoryId && draft.amount === null && draft.content.trim() === "";
    if (empty) {
      showToast("先に内容を入れてください");
      return;
    }
    try {
      const all = await getAll("favorites");
      const rec: Favorite = { ...newBase(), template: isTransfer ? transferToTemplate(tdraft) : draftToTemplate(draft), order: nextFavoriteOrder(all) };
      await saveRecord("favorites", rec);
      showToast("よく使う入力に登録しました");
    } catch (e) {
      showToast(e instanceof Error ? e.message : "登録できませんでした");
    }
  };

  const copyAsNew = () => {
    if (!existing) return;
    if (isTransfer) {
      const t = copyTransferDraft(existing, today);
      if (!t) return;
      setTdraft(t);
      setInitialJson(JSON.stringify({ isTransfer, draft, tdraft: t, reimb: null, settlesTxId: null }));
    } else {
      const d = copyDraft(existing, today);
      if (!d) return;
      setDraft(d);
      setSettlesTxId(null); // 返金が指す立替までは引き継がない
      setInitialJson(JSON.stringify({ isTransfer, draft: d, tdraft, reimb, settlesTxId: null }));
    }
    setExisting(undefined);
    setDecided(null);
    setPanel(null);
    showToast("複製します");
  };

  /** 繰り返しの編集の︙「終了」：終わりの日＝今日 */
  const endRepeatNow = async () => {
    if (mode.kind !== "recurring") return;
    try {
      await saveRecord("recurrings", endRecurringToday(mode.rec, today));
      onChanged();
      showToast("繰り返しを終わりにしました");
      onClose();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "保存できませんでした");
    }
  };

  /** 繰り返しの削除：論理削除。作り済みの明細は残す */
  const removeRepeat = async () => {
    if (mode.kind !== "recurring") return;
    setSaving(true);
    try {
      await softDelete("recurrings", mode.rec.id);
      onChanged();
      showToast("繰り返しを削除しました（作り済みの明細は残っています）");
      onClose();
    } catch (e) {
      setSheet(null);
      setSaving(false);
      showToast(e instanceof Error ? e.message : "削除できませんでした");
    }
  };

  const menu = isFavMode || isRecNew
    ? []
    : isRecMode
    ? [
        { label: "終了", onSelect: () => void endRepeatNow() },
        { label: "削除", onSelect: () => setSheet("deleteRec"), danger: true },
      ]
    : [
        ...(simpleMode && showReimbursement && !isTransfer && draft.type === "expense" ? [{ label: "立替", onSelect: () => setSheet("reimb") }] : []),
        ...(simpleMode && reserveRow ? [{ label: RESERVE_LABEL, onSelect: () => setSheet("reserve") }] : []),
        ...(simpleMode && showReimbursement && settleRow ? [{ label: "返金した立替", onSelect: () => setSheet("settle") }] : []),
        ...(onOpenPayroll && !isEdit ? [{ label: "給料明細から入力", onSelect: () => onOpenPayroll({}) }] : []),
        { label: "よく使う入力に登録", onSelect: () => void registerFavorite() },
        ...(isEdit
          ? [
              { label: "複製", onSelect: copyAsNew },
              { label: "削除", onSelect: () => setSheet("delete"), danger: true },
            ]
          : []),
      ];

  /** よく使う入力のひな形を入れる（日付は今のまま）。使えない資産・分類は空にして、そこを開く */
  const applyTemplate = (template: TransactionTemplate, current: EntryDraft, date: string, accountsNow: readonly Account[], categoriesNow: readonly Category[]) => {
    setSheet(null);
    setDecided(null);
    setError(null);
    if (template.type === "transfer") {
      const r = recallTransferFavorite(template, date, accountsNow);
      if (!r) return;
      setIsTransfer(true);
      setTdraft(r.draft);
      setReimb(null);
      setSettlesTxId(null);
      if (r.focus === "amount") openPad(r.draft.amount);
      else setPanel(r.focus === "from" ? "account" : "to");
      return;
    }
    const r = recallFavorite(template, { ...current, date }, accountsNow, categoriesNow);
    if (!r) return;
    setIsTransfer(false);
    setDraft(r.draft);
    setReimb(null);
    setSettlesTxId(null);
    if (r.focus === "amount") openPad(r.draft.amount);
    else setPanel(r.focus);
  };
  const recall = (template: TransactionTemplate) => applyTemplate(template, draft, curDate, accountList, categories);

  // ---- 表示 ----

  const title =
    mode.kind === "recurring"
      ? "繰り返しを編集"
      : mode.kind === "recurringNew"
        ? "繰り返しを追加"
        : mode.kind === "favoriteNew"
          ? "よく使う入力を追加"
          : mode.kind === "favoriteEdit"
            ? "よく使う入力を編集"
            : `${isTransfer ? "振替" : TYPE_LABELS[draft.type]}${isEdit ? "を編集" : ""}`;
  const amountText =
    panel === "amount" ? (pad.expr === "" ? "" : formatExpr(pad.expr)) : curAmount === null ? "" : curAmount.toLocaleString("ja-JP");
  const feeNow = feeOf(tdraft);
  const feeText = panel === "fee" ? (pad.expr === "" ? "" : formatExpr(pad.expr)) : feeNow > 0 ? feeNow.toLocaleString("ja-JP") : "";
  const setRowRef = (key: string) => (el: HTMLElement | null) => {
    rowRefs.current[key] = el;
  };
  const settleLabel = settlesTxId
    ? settleTarget
      ? `${settleTarget.reimbursement?.counterparty ?? ""}・${shortDate(settleTarget.date)}${settleTarget.content ? `・${settleTarget.content}` : ""}`
      : "削除された立替"
    : "";

  if (sheet === "favorites") {
    return (
      <FavoritesView onPick={recall} onClose={() => setSheet(null)} showToast={showToast} />
    );
  }

  const amountValue = (
    <>
      <span className="entry-label">金額</span>
      <span className={`entry-value amount${panel === "amount" && pad.fresh ? " selected" : ""}`}>
        {amountText === "" ? <span className="entry-ph">0</span> : amountText}
        <span className="unit">円</span>
      </span>
    </>
  );

  return (
    <div className="entry-screen" data-unsaved={unsavedInput} onInputCapture={(e) => { const target = e.target; if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && ["text", "number", "search"].includes(target.type))) typed.current = true; }}>
      <header className="topbar">
        <button type="button" className="icon-btn" aria-label="戻る" onClick={goBack}>
          <Icon name="chevron-left" size={22} />
        </button>
        <h1 className="topbar-title">{title}</h1>
        {!isFavMode && (
          <button type="button" className="icon-btn" aria-label="よく使う入力" onClick={() => setSheet("favorites")}>
            <Icon name="star" size={22} />
          </button>
        )}
        {menu.length > 0 && <KebabMenu items={menu} />}
      </header>

      <main className="entry-body">
        {loadError && (
          <p className="notice danger" role="alert">
            {loadError}
          </p>
        )}
        {accounts === null && !loadError && <p className="muted">読み込んでいます…</p>}
        {accounts !== null && (
          <>
            <div className="segmented entry-types" role="group" aria-label="種類">
              {(["income", "expense"] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  className={`seg${!isTransfer && draft.type === t ? " on" : ""}`}
                  aria-pressed={!isTransfer && draft.type === t}
                  onClick={() => changeType(t)}
                >
                  {TYPE_LABELS[t]}
                </button>
              ))}
              <button type="button" className={`seg${isTransfer ? " on" : ""}`} aria-pressed={isTransfer} onClick={() => changeType("transfer")}>
                振替
              </button>
            </div>

            {existing?.estimated && (
              <div className="estimated-note" role="status">
                <span>見込みの金額です。請求が確定したら金額を直してください</span>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={actual || (curAmount !== null && curAmount !== existing.amount)}
                    disabled={curAmount !== null && curAmount !== existing.amount}
                    onChange={(e) => setActual(e.target.checked)}
                  />
                  実額
                </label>
              </div>
            )}
            {existing?.recurringId && onOpenSettings && (
              <div className="payroll-note" role="status">
                <span>繰り返しから作った明細です</span>
                <button type="button" className="text-btn" onClick={() => onOpenSettings({ page: "recurring", recurringId: existing.recurringId })}>
                  繰り返しを編集
                </button>
              </div>
            )}
            {existing?.payrollBatchId && onOpenPayroll && (
              <div className="payroll-note" role="status">
                <span>給料明細の一部です</span>
                <button type="button" className="secondary-btn" onClick={() => onOpenPayroll({ payrollId: existing.payrollId, batchId: existing.payrollBatchId })}>
                  給料明細として開く
                </button>
              </div>
            )}

            {(mode.kind === "recurring" || mode.kind === "recurringNew") && repeat && (
              <section className="repeat-card" aria-label="繰り返しの設定">
                <RepeatFields value={repeat} onChange={setRepeat} anchorDate={mode.kind === "recurring" ? mode.rec.startDate : curDate} />
              </section>
            )}

            <section className="entry-rows">
              {!isRecMode && !isFavMode && (
              <div className="entry-row">
                <span className="entry-label">{isRecNew ? "開始日" : "日付"}</span>
                <label className="entry-value date-label">
                  {isLocalDate(curDate) ? formatDateJa(curDate) : curDate}
                  <input
                    ref={dateRef}
                    type="date"
                    className="date-overlay"
                    aria-label="日付"
                    value={curDate}
                    onChange={(e) => isLocalDate(e.target.value) && patchCommon({ date: e.target.value })}
                    onClick={(e) => {
                      try {
                        e.currentTarget.showPicker?.();
                      } catch {
                        // 開けなくても、入力欄そのものは使える
                      }
                    }}
                  />
                </label>
                {!existing?.recurringId && !isRecNew && (
                  <button type="button" className={`text-btn repeat-btn${repeat ? " on" : ""}`} onClick={() => setSheet("repeat")}>
                    {repeat ? repeatLabel(repeat) : "繰り返し"}
                  </button>
                )}
              </div>
              )}

              {isTransfer ? (
                <div className="transfer-pair">
                  <div className="pair-rows">
                    <button
                      type="button"
                      ref={setRowRef("account")}
                      className={`entry-row tap${error === "account" ? " invalid" : ""}${panel === "account" ? " active" : ""}`}
                      onClick={() => openPanel("account")}
                    >
                      <span className="entry-label">出金</span>
                      <span className="entry-value">{fromAccount ? fromAccount.name : <span className="entry-ph">選んでください</span>}</span>
                    </button>
                    <button
                      type="button"
                      ref={setRowRef("to")}
                      className={`entry-row tap${error === "to" ? " invalid" : ""}${panel === "to" ? " active" : ""}`}
                      onClick={() => openPanel("to")}
                    >
                      <span className="entry-label">入金</span>
                      <span className="entry-value">{toAccount ? toAccount.name : <span className="entry-ph">選んでください</span>}</span>
                    </button>
                  </div>
                  <button type="button" className="swap-btn" aria-label="入れ替え" onClick={swapAccounts}>
                    <Icon name="swap" size={22} />
                  </button>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    ref={setRowRef("account")}
                    className={`entry-row tap${error === "account" ? " invalid" : ""}${panel === "account" ? " active" : ""}`}
                    onClick={() => openPanel("account")}
                  >
                    <span className="entry-label">資産</span>
                    <span className="entry-value">{account ? account.name : <span className="entry-ph">選んでください</span>}</span>
                  </button>

                  <button
                    type="button"
                    ref={setRowRef("category")}
                    className={`entry-row tap${error === "category" ? " invalid" : ""}${panel === "category" ? " active" : ""}`}
                    onClick={() => openPanel("category")}
                  >
                    <span className="entry-label">分類</span>
                    <span className="entry-value">
                      {names ? (names.child ? `${names.parent}＞${names.child}` : names.parent) : <span className="entry-ph">選んでください</span>}
                    </span>
                  </button>
                </>
              )}

              {isTransfer ? (
                <div className={`entry-row split-row${error === "amount" ? " invalid" : ""}${panel === "amount" ? " active" : ""}`} ref={setRowRef("amount")}>
                  <button type="button" className="entry-hit" onClick={() => openPanel("amount")}>
                    {amountValue}
                  </button>
                  <button type="button" className={`fee-btn${panel === "fee" || feeNow > 0 ? " on" : ""}`} onClick={() => openPanel("fee")}>
                    手数料
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  ref={setRowRef("amount")}
                  className={`entry-row tap${error === "amount" ? " invalid" : ""}${panel === "amount" ? " active" : ""}`}
                  onClick={() => openPanel("amount")}
                >
                  {amountValue}
                </button>
              )}
              {isTransfer && (panel === "fee" || feeNow > 0) && (
                <div className="fee-line">
                  <span>手数料 {feeText === "" ? "0" : feeText}円</span>
                  {feeNow > 0 && (
                    <button type="button" className="text-btn" onClick={clearFee}>
                      なし
                    </button>
                  )}
                </div>
              )}

              {contentFocused && index && (
                // 候補は欄のすぐ上に横1列で出す（下に出すと、キーボードの裏に隠れる。#28）
                <ul className="suggest-bar" aria-label="内容の候補" ref={setRowRef("contentSuggest")}>
                  {contentSuggestions.length === 0 && <li className="suggest-empty">候補なし</li>}
                  {contentSuggestions.map((s) => (
                    <li key={s}>
                      <button
                        type="button"
                        className="chip"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          contentRef.current?.blur(); // 先に離れてから内容を入れる（離れたときの「決めた内容」を上書きするため）
                          patchCommon({ content: s });
                          setDecided(s);
                        }}
                      >
                        {s}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="entry-row content-row" ref={setRowRef("content")}>
                <label className="entry-label" htmlFor="entry-content">
                  内容
                </label>
                <input
                  maxLength={TEXT_MAX.name}
                  id="entry-content"
                  ref={contentRef}
                  className="entry-input"
                  type="text"
                  autoComplete="off"
                  placeholder={isTransfer ? "例：カード引き落とし" : "店名など（空でも保存できます）"}
                  value={curContent}
                  onFocus={() => {
                    setContentFocused(true);
                    if (panel) closePanel();
                    liftToTop("contentSuggest", "content");
                  }}
                  onBlur={(e) => {
                    setContentFocused(false);
                    setDecided(e.currentTarget.value.trim());
                  }}
                  onChange={(e) => patchCommon({ content: e.target.value })}
                />
              </div>
              {hasHint && (
                <div className="hint" role="status">
                  <span className="hint-text">前回：{hintLabel}</span>
                  <button
                    type="button"
                    className="secondary-btn hint-btn"
                    onClick={() => {
                      if (transferHint) setTdraft((d) => ({ ...applyTransferHint(d, transferHint), ...(!showMemo ? { memo: d.memo } : {}) }));
                      else if (entryHint) setDraft((d) => ({
                        ...applyHint(d, entryHint),
                        ...(!showMemo ? { memo: d.memo } : {}),
                        ...(fields.tags === false ? { tagIds: d.tagIds } : {}),
                      }));
                    }}
                  >
                    合わせる
                  </button>
                </div>
              )}

              {showTags && (
                <div className="entry-row tag-row" ref={setRowRef("tag")}>
                  <span className="entry-label">タグ</span>
                  <div className="tag-buttons" role="group" aria-label="タグ（押すと付く・もう一度押すと外れる。いくつでも）">
                    {tagList.map((t) => {
                      const on = draft.tagIds.includes(t.id);
                      return (
                        <button key={t.id} type="button" className={`chip tag-chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => toggleTag(t.id)}>
                          {t.name}
                        </button>
                      );
                    })}
                  </div>
                  {/* 操作はチップの形にしない（00_共通/25「チップの使い分け」。v4.0.0） */}
                  <div className="tag-actions">
                    <button type="button" className="text-btn" onClick={() => setSheet("addTag")}>
                      タグを追加
                    </button>
                    {onOpenSettings && tagList.length > 0 && (
                      <button type="button" className="text-btn" onClick={() => onOpenSettings({ page: "tags" })}>
                        編集
                      </button>
                    )}
                  </div>
                </div>
              )}

              {showMemo && memoFocused && index && !isTransfer && (
                <ul className="suggest-bar" aria-label="メモの語の候補" ref={setRowRef("memoSuggest")}>
                  {memoSuggestions.length === 0 && <li className="suggest-empty">{currentWord(draft.memo) === "" && draft.memo !== "" ? "続きを打つと、過去の語が候補に出ます" : "候補なし"}</li>}
                  {memoSuggestions.map((w) => (
                    <li key={w}>
                      <button
                        type="button"
                        className="chip"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setDraft((d) => ({ ...d, memo: replaceCurrentWord(d.memo, w) }))}
                      >
                        {w}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {showMemo && <div className="entry-row memo-row" ref={setRowRef("memo")}>
                <label className="entry-label" htmlFor="entry-memo">
                  メモ
                </label>
                <textarea
                  maxLength={TEXT_MAX.memo}
                  id="entry-memo"
                  ref={memoRef}
                  className="entry-input memo-input"
                  rows={1}
                  placeholder={isTransfer ? "自由に書けます" : "誰と・何のため など"}
                  value={curMemo}
                  onFocus={() => {
                    setMemoFocused(true);
                    if (panel) closePanel();
                    liftToTop("memoSuggest", "memo");
                  }}
                  onBlur={() => setMemoFocused(false)}
                  onChange={(e) => patchCommon({ memo: e.target.value.replace(/\n/g, " ") })}
                />
              </div>}

              {!simpleMode && showReimbursement && !isTransfer && draft.type === "expense" && (
                <button
                  type="button"
                  ref={setRowRef("reimb")}
                  className={`entry-row tap${error === "reimb" ? " invalid" : ""}`}
                  onClick={() => setSheet("reimb")}
                >
                  <span className="entry-label">立替</span>
                  <span className="entry-value">
                    {reimb ? `${reimb.counterparty} ${formatYen(reimb.amount)}` : <span className="entry-ph">うち誰の分かあれば</span>}
                  </span>
                </button>
              )}

              {!simpleMode && reserveRow && (
                <>
                  <button type="button" ref={setRowRef("reserve")} className="entry-row tap" onClick={() => setSheet("reserve")}>
                    <span className="entry-label settle-label">{RESERVE_LABEL}</span>
                    <span className="entry-value">
                      {selectedReserve ? (
                        <>
                          {selectedReserve.name}
                          <span className="settle-rest">（残高 {formatYen(reserveAvailable)}）</span>
                        </>
                      ) : (
                        <span className="entry-ph">使わない</span>
                      )}
                    </span>
                  </button>
                  {reserveOver > 0 && (
                    <p className="field-hint pad-hint settle-over" role="status">
                      残高を{formatYen(reserveOver)}こえます。こえた分は使える額から出ます。
                    </p>
                  )}
                </>
              )}

              {!simpleMode && showReimbursement && settleRow && (
                <>
                  <button type="button" ref={setRowRef("settle")} className="entry-row tap settle-row" onClick={() => setSheet("settle")}>
                    <span className="entry-label settle-label">返金した立替</span>
                    <span className="entry-value wrap2">
                      {settlesTxId ? (
                        <>
                          {settleLabel}
                          {settleRemaining !== null && settleTarget && <span className="settle-rest">（残り {formatYen(settleRemaining)}）</span>}
                        </>
                      ) : (
                        <span className="entry-ph">未回収の立替から選ぶ</span>
                      )}
                    </span>
                  </button>
                  {settleOver > 0 && settleRemaining !== null && (
                    <p className="field-hint pad-hint settle-over" role="status">
                      残り{formatYen(settleRemaining)}より多い返金です。多い分は収入として数えます。
                    </p>
                  )}
                </>
              )}
              {refundRow && (
                <button type="button" ref={setRowRef("refund")} className="entry-row tap settle-row" onClick={() => { setRefundQuery(""); setSheet("refund"); }}>
                  <span className="entry-label settle-label">返金した支出</span>
                  <span className="entry-value refund-value">
                    {refundsTxId ? (
                      refundTarget ? (
                        <>
                          <span>{shortDate(refundTarget.date)}{refundTarget.content ? `・${refundTarget.content}` : ""}・{formatYen(refundTarget.amount)}</span>
                          {refundable !== null && refundable !== refundTarget.amount && <span className="settle-rest">ほかの返金のあと まだ返っていない {formatYen(refundable)}</span>}
                          {refundable !== null && draft.amount !== null && draft.amount > refundable && (
                            <span className="settle-rest">{formatYen(draft.amount - refundable)}は支出を超えた分として収入に数えます</span>
                          )}
                        </>
                      ) : allTxs === null ? "" : "削除された支出"
                    ) : (
                      <span className="entry-ph">返品・キャンセルした支出を選ぶ（なくてもよい）</span>
                    )}
                  </span>
                </button>
              )}
            </section>
          </>
        )}
        {/* 文字を打っている間は下に余白を足して、欄を画面の上まで寄せられるようにする */}
        {(contentFocused || memoFocused) && <div className="typing-space" aria-hidden="true" />}
      </main>

      {panel === "account" && (
        <AccountPanel
          title={isTransfer ? "出金" : "資産"}
          accounts={selectableAccounts(accountList, isTransfer ? tdraft.fromId : draft.accountId)}
          selectedId={isTransfer ? tdraft.fromId : draft.accountId}
          lastUsedId={lastAccountId}
          onSelect={selectAccount}
          onClose={closePanel}
          onAdd={() => setAccountEdit({ id: null })}
          onEdit={() => setAccountEdit("pick")}
        />
      )}
      {panel === "to" && (
        <AccountPanel
          title="入金"
          accounts={selectableAccounts(accountList, tdraft.toId)}
          selectedId={tdraft.toId}
          lastUsedId={null}
          disabledId={tdraft.fromId}
          onSelect={selectTo}
          onClose={closePanel}
          onAdd={() => setAccountEdit({ id: null })}
          onEdit={() => setAccountEdit("pick")}
        />
      )}
      {panel === "category" && (
        <CategoryPanel
          groups={selectableCategoryGroups(categories, kindOf(draft.type), draft.categoryId)}
          selectedId={draft.categoryId}
          initialParentId={from?.categoryParentId}
          onSelect={selectCategory}
          onClose={closePanel}
          onAdd={onOpenSettings && ((parentId) => onOpenSettings({ page: "categories", kind: kindOf(draft.type), ...(parentId ? { newLeafIn: parentId } : { newGroup: true }) }))}
          onEdit={onOpenSettings && ((parentId) => onOpenSettings({ page: "categories", kind: kindOf(draft.type), groupId: parentId }))}
        />
      )}
      {(panel === "amount" || panel === "fee") && (
        <AmountPad title={panel === "fee" ? "手数料" : "金額"} expr={pad.expr} onKey={padKey} onFinish={finishPad} onClose={closePanel} />
      )}

      {panel === null && (
        <footer className="entry-footer">
          {isEdit && <button type="button" className="secondary-btn danger-text" disabled={saving} onClick={() => setSheet("delete")}>削除</button>}
          {isRecMode && <button type="button" className="secondary-btn danger-text" disabled={saving} onClick={() => setSheet("deleteRec")}>削除</button>}
          {!isEdit && !isRecLike && !isFavMode && (
            <button type="button" className="secondary-btn" disabled={saving} onClick={() => void save(true)}>
              続ける
            </button>
          )}
          <button type="button" className="primary-btn save-btn" disabled={saving} onClick={() => void save(false)}>
            保存
          </button>
        </footer>
      )}

      {sheet === "reimb" && (
        <ReimburseSheet
          initial={reimb}
          expenseAmount={draft.amount}
          history={reimburseSet}
          onDecide={decideReimb}
          onRemove={() => {
            setReimb(null);
            setSheet(null);
            if (error === "reimb") setError(null);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "reserve" && (
        <ReservePicker reserves={reserveChoices} moves={reserveMoves} selected={reserveId} excludeTxId={existing?.id} onPick={setReserveId} onClose={() => setSheet(null)} onAdd={() => { setSheet(null); setReserveAdd(true); }} />
      )}
      {plannedAsk && (
        <PlannedPaySheet
          candidates={plannedAsk.candidates}
          paid={plannedAsk.paid}
          onChoose={(planned, choice) => plannedAsk.answer({ planned, choice })}
          onKeep={() => plannedAsk.answer(null)}
        />
      )}
      {reserveAdd && (
        <ReserveEditor
          reserve={null}
          initialPurpose="spend"
          reserves={reserves}
          showToast={showToast}
          onDone={() => {
            void reloadLists();
            setReserveAdd(false);
            setSheet("reserve");
          }}
          onClose={() => {
            setReserveAdd(false);
            setSheet("reserve");
          }}
        />
      )}
      {accountEdit === "pick" && (
        <ChoiceSheet
          title="どの資産を編集しますか"
          options={accountList.filter((a) => a.deletedAt === null).map((a) => ({ value: a.id, label: a.name }))}
          value={null}
          onSelect={(id) => setAccountEdit({ id })}
          onClose={() => setAccountEdit((cur) => (cur === "pick" ? null : cur))}
        />
      )}
      {accountEdit !== null && accountEdit !== "pick" && (
        <AccountEditHost
          accountId={accountEdit.id}
          onClose={(message) => {
            setAccountEdit(null);
            if (message) showToast(message);
            void reloadLists();
          }}
        />
      )}
      {sheet === "addTag" && <TagNameSheet tags={tagDefs} onSave={addTag} onClose={() => setSheet(null)} />}
      {sheet === "refund" && allTxs && (
        <BottomSheet title="返金した支出" onClose={() => setSheet(null)}>
          <p className="sheet-message">返品・キャンセルした支出を選ぶと、その支出は返ってきた分を引いた額で、買った日に数えます。この返金は収入に入りません（支出を超えた分だけ収入）。</p>
          <input
            type="search"
            className="text-input search-input"
            placeholder="内容・金額・分類で探す"
            aria-label="返金した支出を探す"
            maxLength={50}
            enterKeyHint="search"
            value={refundQuery}
            onChange={(e) => setRefundQuery(e.target.value)}
          />
          {(() => {
            const words = refundQuery.trim().toLowerCase().replace(/[,，円]/g, "").split(/\s+/).filter(Boolean);
            const catById = new Map(categories.map((c) => [c.id, c.name]));
            const all = refundCandidates(allTxs, curDate, existing?.id);
            const items = words.length === 0 ? all : all.filter(({ tx }) => {
              const hay = [tx.content, tx.memo, String(tx.amount), tx.categoryId ? catById.get(tx.categoryId) ?? "" : ""].join(" ").toLowerCase();
              return words.every((w) => hay.includes(w));
            });
            return items.length === 0 ? <p className="empty-note">{words.length > 0 ? "見つかりませんでした" : "選べる支出がありません（返金の日までの支出）"}</p> : (
              <ul className="choice-list">
                {refundsTxId && (
                  <li><button type="button" className="choice" onClick={() => { setRefundsTxId(null); setSheet(null); }}><span className="choice-label">選ばない</span></button></li>
                )}
                {items.map(({ tx, refundable: left }) => (
                  <li key={tx.id}>
                    <button type="button" className="choice" onClick={() => {
                      setRefundsTxId(tx.id);
                      setSheet(null);
                      setDraft((dd) => ({ ...dd, content: dd.content.trim() === "" ? tx.content : dd.content, amount: dd.amount === null ? left : dd.amount }));
                    }}>
                      <span className="choice-text">
                        <span className="choice-label">{shortDate(tx.date)}{tx.content ? `・${tx.content}` : ""}・{formatYen(tx.amount)}</span>
                        {left !== tx.amount && <span className="choice-desc">まだ返っていない {formatYen(left)}</span>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            );
          })()}
        </BottomSheet>
      )}
      {sheet === "settle" && <OutstandingPicker groups={outstandingGroups(reimburseSet, existing?.id)} onPick={pickSettle} onClose={() => setSheet(null)} />}
      {sheet === "repeat" && (
        <RecurrenceSheet
          initial={repeat}
          defaultDraft={defaultRepeat(curDate)}
          anchorDate={curDate}
          startDate={curDate}
          onDecide={(d) => {
            setRepeat(d);
            setSheet(null);
          }}
          onRemove={() => {
            setRepeat(null);
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "similar" && similar && (
        <ConfirmSheet
          title="似た繰り返しがあります"
          message={[...similar.lines, "", "同じものを二重に作っていないか確かめてください。別のものなら、このまま作れます。"].join("\n")}
          confirmLabel="作成"
          onConfirm={() => {
            similarOk.current = true;
            setSheet(null);
            void save(similar.andContinue);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "deleteRec" && (
        <ConfirmSheet
          title="この繰り返しを削除しますか"
          message="これから明細は作られなくなります。作り済みの明細は残ります。"
          confirmLabel="削除する"
          danger
          busy={saving}
          onConfirm={() => void removeRepeat()}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "discard" && (
        <ConfirmSheet
          title="入力した内容を破棄しますか"
          message="ここまでの入力は保存されません。"
          confirmLabel="破棄"
          cancelLabel="キャンセル"
          danger
          onConfirm={onClose}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "delete" && (
        <ConfirmSheet
          title="この明細を削除しますか"
          message="削除したあと、数秒のあいだは「元に戻す」で戻せます。"
          confirmLabel="削除する"
          danger
          busy={saving}
          onConfirm={() => void remove()}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
}
