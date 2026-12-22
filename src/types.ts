// 型定義。正本は 05_開発・Webアプリ/17_家計簿/171_家計簿_初期仕様.md §5

/** データを入れるストア（IndexedDB のオブジェクトストア）の名前。設定（settings）は別扱い */
export const DATA_STORE_NAMES = [
  "accounts",
  "categories",
  "transactions",
  "recurrings",
  "favorites",
  "payrolls",
  "reserves",
  "reserveMoves",
  "plannedExpenses",
  "plannedIncomes",
  "budgetSnapshots",
  "cardStatements",
  "subscriptionReviews",
  "tags",
] as const;
export type DataStoreName = (typeof DATA_STORE_NAMES)[number];

export type Id = string; // UUID（初期分類だけは端末をまたいで同じになる固定の文字列）

/** 全レコード共通。削除は deletedAt に時刻を入れる論理削除 */
export interface Base {
  id: Id;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
  deletedAt: string | null;
}

export type HolidayShift = "before" | "after" | "none";

export type AccountGroup = "cash" | "emoney" | "bank" | "card" | "investment" | "other";
/** 残高を確かめた記録（v0.15.0）：この日の終わりの残高が、実際の残高と合っていた */
export interface BalanceCheck {
  date: string; // YYYY-MM-DD
  balance: number; // その日の終わりの、アプリの残高（カードはマイナスの未払い）
}

export interface Account extends Base {
  name: string;
  group: AccountGroup;
  order: number;
  includeInUsable: boolean; // 使える資産に含める（投資・定期などは false）
  showAdjustmentsInEntries?: boolean; // 全体の明細に残高修正を表示。未設定の既存資産は表示
  lastCheck?: BalanceCheck | null; // 最後に実際の残高と合っていると確かめた日と、その日の終わりの残高（v0.15.0）。未設定は「まだ確かめていない」
  hidden: boolean; // 非表示（アーカイブ）
  openingBalance: number; // 初期残高（1円単位の整数）
  card?: {
    paymentDay: number; // 引き落とし日（例 27）
    holidayShift: HolidayShift;
    paymentAccountId: Id; // 引き落とし口座
  };
}

export type CategoryKind = "income" | "expense";
/** 旧：タグの設定。v1.6.0からは使わない（お金の種類 costType に置き換え）。古いバックアップを読めるよう項目だけ残す */
export type TagMode = "defaultDaily" | "mustChoose" | "none";
/** お金の種類（支出の小分類）：固定費／変動費 */
export type CostType = "fixed" | "variable";
export interface Category extends Base {
  kind: CategoryKind;
  parentId: Id | null; // 大分類は null、小分類は大分類の id
  name: string;
  order: number;
  tagMode: TagMode;
  /** お金の種類（支出の小分類）。無い古いデータは tagMode から決める（none→固定費、それ以外→変動費。v1.6.0） */
  costType?: CostType;
  /** 月（区切り）の目安の金額。無い＝目安なし（v1.6.0） */
  monthlyTarget?: number;
  hidden: boolean;
}

export type TxType = "income" | "expense" | "transfer" | "adjustment";
/** タグの保存値。表示は daily＝タグなし（—）、satisfied＝満足、regret＝見直し（v1.6.0。保存値は古いバックアップのまま残す） */
export type Tag = "daily" | "satisfied" | "regret";
export type TxSource = "manual" | "recurring" | "import";
export interface Transaction extends Base {
  type: TxType;
  date: string; // YYYY-MM-DD
  amount: number; // 残高修正（adjustment）だけ符号つき（増えたら正、減ったら負）。ほかの種類は正の数
  accountId: Id;
  toAccountId?: Id;
  fee?: number; // 振替の手数料
  categoryId?: Id; // 収入・支出は必須（小分類）
  content: string;
  memo: string;
  /** 古いタグ（〜v2.x）。読むときは tagLogic.txTagIds で初めのタグ（満足・見直し）に読み替える。新しく保存するときは tagIds にして消す（v3.0.0） */
  tag?: Tag;
  /** 付けたタグ（自分で作るタグ。1つの明細に複数。空なら持たない。v3.0.0） */
  tagIds?: Id[];
  /** 立替。settledTxId は段階4から使わない。返金は settles で数える（1回で返ってくる前提の項目だったため。型は互換のために残す） */
  reimbursement?: { counterparty: string; amount: number; settledTxId?: Id };
  /** 返金の収入が、どの立替（支出）を返したか。立替の残り = 立替の金額 − これで指す収入の合計 */
  settles?: { txId: Id };
  /** 返品・キャンセルの返金の収入が、どの支出を返したか（収入「一時収入＞返金」だけ。v3.9.0） */
  refunds?: { txId: Id };
  /** 返金で返ってきた額の合計（支出だけ。返金の収入の refunds から作る。アプリを開いたとき・保存したときにそろえる。v3.9.0） */
  refunded?: number;
  /** 返金の収入のうち、元の支出を超えた額（ふつうの収入として数える。refunds から作る。v4.0.0） */
  refundOver?: number;
  reserveId?: Id; // 取り置きから払った支出
  estimated?: boolean; // 見込み額
  reconciledStatementId?: Id; // カード照合済み
  recurringId?: Id;
  payrollId?: Id;
  /** 給料明細1枚分（その月の支給・控除・精算）を束ねるid。同じ明細の取引は同じ値を持つ */
  payrollBatchId?: Id;
  source: TxSource;
}

/** 取引のひな形（繰り返し・よく使う入力で使う） */
export type TransactionTemplate = Omit<Transaction, keyof Base | "date" | "source">;

export type RecurringEvery = "month" | "nMonths" | "year" | "week";
export interface Recurring extends Base {
  template: TransactionTemplate;
  /**
   * 繰り返しのルール。day：毎月・◯か月ごと＝1〜31 か "last"（末日）、毎年＝month（1〜12）と合わせた日、毎週＝1（月）〜7（日）。
   * n は「◯か月ごと」の間隔（2〜12）
   */
  rule: { every: RecurringEvery; n?: number; day: number | "last"; month?: number };
  startDate: string;
  endDate?: string;
  /** どの予定日まで明細を作ったか（休日の移動をする前の日付）。二重に作らないために覚える */
  generatedThrough?: string;
  holidayShift: HolidayShift;
  estimated: boolean; // 毎月金額が変わるもの
}

export interface Favorite extends Base {
  template: TransactionTemplate;
  order: number;
}

/** lineId は行ごとの固定のid（前回の金額を行の順番ではなく行に結びつけるため） */
export type PayrollLine =
  | { lineId: Id; kind: "pay" | "deduction"; categoryId: Id; label: string; amount: number; variable?: boolean; months?: number[] }
  | { lineId: Id; kind: "settlement"; accountId: Id; label: string; amount: number; variable?: boolean; months?: number[] }; // months＝入る月（1〜12、小さい順。無い＝毎月。v1.7.0）。 社員証などの精算（支出にしない）。variable＝毎回変わる行（残業代など。見通しの手取りから除く）
export interface Payroll extends Base {
  name: string;
  accountId: Id;
  day: number;
  holidayShift: HolidayShift;
  /** 支給する月（1〜12、小さい順）。無い＝毎月。賞与など「毎年6月と12月」のひな形で使う（#26） */
  months?: number[];
  lines: PayrollLine[];
  /** 行ごとの前回の金額（キーは lineId）。次の月の初期値にする */
  lastAmounts?: Record<string, number>;
  /** 設定の給料日と違う支給日のまま使う（副業など。「このままにする」を選んだひな形。次から違いを知らせない）。無ければ聞く（v1.9.0） */
  paydayDiffOk?: boolean;
}

export interface Reserve extends Base {
  name: string;
  targetAmount?: number;
  targetMonth?: string; // YYYY-MM
  closedAt?: string;
  /** 使い切っても自動で閉じない印。無い＝旧「1回きり」（使い切ると自動で閉じる）。v4.9.0 から新しく作るものは用途に関係なく true。用途（purpose）とは別に持つ */
  repeat?: boolean;
  /** 用途（v4.9.0）：spend＝やりくり、save＝貯金。無い＝未選択（v4.8.0 までに作ったもの。推測して入れない） */
  purpose?: ReservePurpose;
  /** やりくりの「月の目安」（v4.9.0）。目標額・旧目安とは別に持ち、互いに上書きしない */
  monthlyGuide?: number;
  /** 旧「1回分の目安」（v4.9.0）：旧「くり返し」に用途を付けたとき、targetAmount から移して残す。本人が選んだときだけ新しい欄へ使う */
  oldGuide?: number;
  /** この日より前に始まった週の「週の余り」は動かさない（v4.9.0）。閉じたものをまた使うとき・旧設定がオフのときに入れる */
  weekFixedBefore?: string;
  /** 旧「ゆとり」の設定（v1.5.0〜v4.8.0）。id は固定の "yutori"。v4.9.0 からは Settings.weekSurplus が無いときに読み替えるだけで、書き換えない */
  yutori?: {
    /** 週の余りを自動で入れる */
    autoWeekSurplus: boolean;
    /** 予算を超えた週は、超えた分をゆとりから引く */
    subtractOverspend: boolean;
    /** この日以降に始まる週から数える（作った日） */
    since: string;
  };
}

export type ReservePurpose = "spend" | "save";

export type ReserveMoveKind = "assign" | "release" | "spend";
export interface ReserveMove extends Base {
  reserveId: Id;
  date: string;
  amount: number;
  kind: ReserveMoveKind;
  txId?: Id;
  /** ゆとりの週の余りの出し入れの印：その週の初日（id は yutori-week-<初日> に固定。v1.5.0） */
  weekStart?: string;
  /** 週の余り：予算を超えた週は引く設定だったか（v4.9.0。設定を含めない取り込みでも、あとから直せるように記録にも持つ） */
  weekSubtract?: boolean;
  /** 週の余り：その週の予算（v4.9.0）。設定を含めずに取り込み、この端末の予算と違うときだけ入れる */
  weekBudget?: number;
  /** 取り置きから取り置きへ移したときの2件に付ける共通のid（v1.5.0） */
  transferId?: Id;
  /** 移した相手の取り置きのid（v1.5.0） */
  counterpartReserveId?: Id;
}

export interface PlannedExpense extends Base {
  name: string;
  month: string; // YYYY-MM
  amount: number;
  reserveId?: Id;
  /** 済みにしたときの支出（明細なしで済みにしたときは無い） */
  doneTxId?: Id;
  /** 済みにした時刻。済みの判定はこれで行う（明細なしでも済みにできるため） */
  doneAt?: string;
  /** 繰り返し（v1.7.0）：◯か月ごと（毎年＝12）。無い＝繰り返さない。払ったら、払った月から数えて次の1件を作る */
  repeatMonths?: number;
  /** 払ったときに作った次の1件（支払いを取り消すとき、手つかずならいっしょに消す） */
  nextId?: Id;
  /** 一部を払って「残り◯円にする」を選んだ支払い（v4.9.0）。amount からはもう引いてある。同じ支払いで二度減らさないためと、あとで支払いが変わったことに気づくために持つ */
  partials?: PlannedPartial[];
}

export interface PlannedPartial {
  txId: Id;
  /** 引いた額（そのときの支払い額） */
  amount: number;
}

/** 予定収入（予定出費の逆）。賞与など、入る月は分かるが額が決まっていない収入。見通しにだけ入り、使える額・予算には入れない */
export interface PlannedIncome extends Base {
  name: string;
  month: string; // YYYY-MM
  amount: number;
  /** 入る資産（任意） */
  accountId?: Id;
  /** 「入った」にしたときの収入（明細なしで済みにしたときは無い） */
  doneTxId?: Id;
  /** 「入った」にした時刻。済みの判定はこれで行う */
  doneAt?: string;
}

export type BudgetPeriod = "week" | "month";
export interface BudgetSnapshot extends Base {
  period: BudgetPeriod;
  start: string;
  end: string;
  amount: number;
  /** 決めたときに使った数字（使える資産・生活防衛資金・取り置き残高・決まった出費・残り日数・1日あたり など）。決め直したときは recalculatedAt（時刻のミリ秒）を足す */
  basis: BudgetBasis;
}

/** 予算を決めたときの数字。mode は予算の決め方（'manual'＝旧方式の自分で決めた月の予算、'daily'＝日ごとの額の合計（v1.5.0〜）。無ければ自動） */
export type BudgetBasis = { mode?: "manual" | "auto" | "daily" } & { [key: string]: number | string | undefined };

export interface CardStatement extends Base {
  cardAccountId: Id;
  paymentDate: string;
  actualAmount: number;
  diff: number;
}

/** サブスクの見直しの記録（reviewedAt の日に、内容ごとに「続ける／やめる」を選んだ） */
export type SubscriptionDecision = "keep" | "cancel";
export type SubscriptionTarget = { kind: "categories"; ids: Id[] } | { kind: "tag"; id: Id };

export interface SubscriptionReviewItem {
  cancellation?: { nextDate: string; confirmedAt?: string; checkedAt?: string };
  content: string;
  decision: SubscriptionDecision;
  /** 見直したときの直近の金額 */
  amount: number;
}
export interface SubscriptionReview extends Base {
  reviewedAt: string; // YYYY-MM-DD
  items: SubscriptionReviewItem[];
}

/** 日の種類（仕事日・休日など。初期は work・off の2つ。名前と額は変えられる） */
export interface DayType {
  id: string;
  name: string;
  amount: number;
}
/** 日の種類の割り当て方：曜日で決める／周期（例：4勤2休）で決める */
export type DayPattern =
  | { kind: "weekday"; /** 7要素。0=月〜6=日。DayType.id */ byWeekday: string[]; /** 祝日をこの種類にする。無ければ曜日どおり */ holidayType?: string }
  | { kind: "cycle"; /** 周期の最初の日（YYYY-MM-DD） */ start: string; /** 1日ずつの種類。例：4勤2休＝work×4, off×2 */ sequence: string[] };
/** 予算の決め方（日の額のもとになる）：区切りの合計／1日の額／日の種類ごと */
export type BudgetRule =
  | { kind: "monthTotal"; amount: number }
  | { kind: "perDay"; amount: number }
  | { kind: "dayTypes"; types: DayType[]; pattern: DayPattern };
/** from の日から効く予算の決め方。変えた日より前の日の額は変わらない */
export interface BudgetPlanEntry {
  from: string;
  rule: BudgetRule;
}

export type BudgetMonthBoundary = "payday" | "calendar";
export type BudgetMode = "auto" | "manual" | "none";
export type RecordingField = "tags" | "memo" | "reimbursement";
export type RecordingFields = Partial<Record<RecordingField, boolean>>;
export type WeekStart = "monday" | "sunday";
export type HomeMainFigure = "remaining" | "spent";
/** 設定。1端末に1つだけ持つ（IndexedDB の settings ストア、キー "app"）。バックアップには入るが、追加インポートでは上書きしない */
export interface Settings {
  paydayConfigured?: boolean;
  /** 古い設定（v3.3.0〜v4.0.0 の集計の月の始まり）。v4.1.0 から読まない（月の始まりは budgetMonthBoundary の1つ）。古いバックアップを読めるように型だけ残す */
  summaryMonthStart?: "calendar" | "payday";
  /** 給料日を入れたときに「月の始まりも給料日にしますか」を聞いたか（1回だけ聞く。v4.1.0） */
  monthStartAsked?: boolean;
  payday: number; // 初期値 25
  paydayHolidayShift: HolidayShift; // 初期値 'before'
  defenseFund: number; // 初期値 0（一般向け。本人用の値は本人用の初期データで入れる）
  /** 月の始まり（v4.1.0）：予算の月・集計の月・見通しの区切り・使える額の期限をこれで区切る。payday＝給料日、calendar＝1日。初期値 'calendar'（〜v4.0.0 は 'payday'） */
  budgetMonthBoundary: BudgetMonthBoundary;
  /** 予算の決め方。auto＝使える額から自動／manual＝月の予算を自分で決める（週はそこから自動で割る）。初期値 'auto' */
  budgetMode: BudgetMode;
  yutoriResumeFrom?: string;
  /** 週の余りの行き先の履歴（v4.9.0。from の古い順）。無い＝まだ読み替えていない（旧「ゆとり」の設定から決める）。空＝使える額に残す */
  weekSurplus?: WeekSurplusEntry[];
  /** 自分で決める月の予算（manual のとき。1円以上）。初期値 null */
  monthlyBudget: number | null;
  homeMainFigure: HomeMainFigure; // 初期値 'remaining'
  weekStart: WeekStart; // 初期値 'monday'。週の予算・ホームの週・明細の週別・カレンダー・集計の週に効く
  backupReminderDays: number; // 最後のバックアップから何日で知らせるか
  lastBackupAt: string | null;
  /** 日ごとの予算（manual のとき）。from の古い順。無ければ monthlyBudget を「区切りの合計」として使う（旧設定との互換） */
  budgetPlans?: BudgetPlanEntry[];
  /** 日の種類の付け替え（シフト・有休・休日出勤など）。日付 → DayType.id。すぐ効く */
  dayTypeOverrides?: Record<string, string>;
  /** 画面を簡単にする。未設定はオフ */
  simpleMode?: boolean;
  /** 集計で隠す項目。無い場合は表示モードごとの既定を使う */
  hiddenSummarySections?: string[];
  hideSummaryAdjustmentByDefault?: boolean;
  summaryTagSplit?: boolean;
  subscriptionTarget?: SubscriptionTarget;
  subscriptionTargetReset?: boolean;
  recordingFields?: RecordingFields;
  /** 集計項目の表示順。古い設定には無い */
  summarySectionOrder?: string[];
}

/** 週の余りの行き先（v4.9.0）。from 以降に始まる週に効く */
export interface WeekSurplusEntry {
  from: string;
  /** 移す先（目的別のお金）。null＝使える額に残す */
  reserveId: Id | null;
  /** 予算を超えた週は、超えた分を移す先から引く */
  subtractOverspend: boolean;
}

/** データストア名ごとのレコード型 */
export interface DataStoreRecords {
  accounts: Account;
  categories: Category;
  transactions: Transaction;
  recurrings: Recurring;
  favorites: Favorite;
  payrolls: Payroll;
  reserves: Reserve;
  reserveMoves: ReserveMove;
  plannedExpenses: PlannedExpense;
  plannedIncomes: PlannedIncome;
  budgetSnapshots: BudgetSnapshot;
  cardStatements: CardStatement;
  subscriptionReviews: SubscriptionReview;
  tags: TagDef;
}

/** 自分で作るタグ（v3.0.0）。初めから「満足」「見直し」が入っている（固定のid。名前を変える・消すのも自由） */
export interface TagDef extends Base {
  hidden?: boolean;
  name: string;
  /** 並び（小さい順） */
  order: number;
  /** 色の番号（作った順に自動。グラフで見分けるためだけに使う） */
  colorIndex: number;
}

/** 全データストアの中身 */
export type DataSet = { [K in DataStoreName]: DataStoreRecords[K][] };

/** 変換スクリプトが付ける「取り込み元」（任意。追加インポートの確認に出す） */
export interface BackupSource {
  type: string;
  label: string;
  fileName?: string;
  convertedAt?: string;
  importFrom?: string;
}

/** 本人用の初期データ（make_profile.py で作るファイル）が付ける印。あると追加インポートの「設定も読み込む」が初期でオンになる */
export interface BackupProfile {
  label: string;
  createdAt: string;
}

/** バックアップファイル（schemaVersion 1）。論理削除したものも含む */
export interface BackupFile extends DataSet {
  app: "kakeibo-app";
  schemaVersion: 1;
  exportedAt: string;
  settings: Settings;
  /** 変換スクリプトで作ったファイルだけが持つ */
  source?: BackupSource;
  /** 本人用の初期データだけが持つ */
  profile?: BackupProfile;
}
