import { BACKUP_APP_NAME, BACKUP_SCHEMA_VERSION } from "./constants.js";
import { isIsoDateTime, isLocalDate, isMonthKey } from "./dateUtils.js";
import { LEGACY_PLAN_FROM } from "./dayBudgetLogic.js";
import { isYen } from "./money.js";
import { isValidPayMonths } from "./payrollLogic.js";
import { DATA_STORE_NAMES } from "./types.js";
import type { BackupFile, DataSet, DataStoreName, Settings } from "./types.js";

/** 全データストア＋設定からバックアップを作る（論理削除したものも含む） */
export function buildBackup(data: DataSet, settings: Settings, exportedAt: string): BackupFile {
  return {
    app: BACKUP_APP_NAME,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt,
    accounts: data.accounts,
    categories: data.categories,
    transactions: data.transactions,
    recurrings: data.recurrings,
    favorites: data.favorites,
    payrolls: data.payrolls,
    reserves: data.reserves,
    reserveMoves: data.reserveMoves,
    plannedExpenses: data.plannedExpenses,
    plannedIncomes: data.plannedIncomes,
    budgetSnapshots: data.budgetSnapshots,
    cardStatements: data.cardStatements,
    subscriptionReviews: data.subscriptionReviews,
    tags: data.tags,
    settings,
  };
}

export function backupFileName(dateKey: string): string {
  return `kakeibo-backup-${dateKey}.json`;
}

export type ValidationResult = { ok: true; backup: BackupFile } | { ok: false; reason: string };

type Rec = Record<string, unknown>;
/** 検証関数：問題があれば理由（日本語）を、なければ null を返す */
type Check = (v: Rec, at: string) => string | null;

function isRecord(v: unknown): v is Rec {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const isStr = (v: unknown): v is string => typeof v === "string";
const isNonEmptyStr = (v: unknown): v is string => typeof v === "string" && v !== "";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isYutoriSetting = (v: unknown): boolean =>
  typeof v === "object" && v !== null && !Array.isArray(v) && isBool((v as Rec).autoWeekSurplus) && isBool((v as Rec).subtractOverspend) && isLocalDate((v as Rec).since);
const isPartials = (v: unknown): boolean =>
  Array.isArray(v) && v.every((x) => isRecord(x) && isNonEmptyStr(x.txId) && isYen(x.amount) && (x.amount as number) > 0) && new Set(v.map((x) => (x as Rec).txId)).size === v.length;
const isPositiveYen = (v: unknown): boolean => isYen(v) && (v as number) > 0;
const isBalanceCheck = (v: unknown): boolean =>
  v === null || (typeof v === "object" && !Array.isArray(v) && isLocalDate((v as Rec).date) && isYen((v as Rec).balance));

/** 空でない文字列の配列（1つ以上・重なりなし） */
function isIdList(v: unknown): boolean {
  return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x !== "") && new Set(v).size === v.length;
}
function oneOf(v: unknown, options: readonly string[]): boolean {
  return typeof v === "string" && options.includes(v);
}

/** 必須の文字列 */
function reqStr(v: Rec, key: string, at: string): string | null {
  return isStr(v[key]) ? null : `${at}.${key} が文字列ではありません`;
}
function reqId(v: Rec, key: string, at: string): string | null {
  return isNonEmptyStr(v[key]) ? null : `${at}.${key} が空でない文字列ではありません`;
}
function reqBool(v: Rec, key: string, at: string): string | null {
  return isBool(v[key]) ? null : `${at}.${key} が true/false ではありません`;
}
function reqYen(v: Rec, key: string, at: string): string | null {
  return isYen(v[key]) ? null : `${at}.${key} が整数の金額ではありません（小数・文字列は読み込めません）`;
}
function reqInt(v: Rec, key: string, at: string): string | null {
  return Number.isSafeInteger(v[key]) ? null : `${at}.${key} が整数ではありません`;
}
function reqEnum(v: Rec, key: string, options: readonly string[], at: string): string | null {
  return oneOf(v[key], options) ? null : `${at}.${key} が ${options.join(" / ")} のどれかではありません`;
}
function reqDate(v: Rec, key: string, at: string): string | null {
  return isLocalDate(v[key]) ? null : `${at}.${key} が YYYY-MM-DD 形式の実在する日付ではありません`;
}
function reqIso(v: Rec, key: string, at: string): string | null {
  return isIsoDateTime(v[key]) ? null : `${at}.${key} が時刻つきの日時（ISO 8601）ではありません`;
}

/** 無くてもよい項目（undefined なら OK。あれば check で検証） */
function opt(v: Rec, key: string, at: string, check: (value: unknown) => boolean, what: string): string | null {
  if (v[key] === undefined) return null;
  return check(v[key]) ? null : `${at}.${key} が ${what} ではありません`;
}

/** 先に見つかった問題を返す */
function first(...results: Array<string | null>): string | null {
  for (const r of results) if (r !== null) return r;
  return null;
}

const HOLIDAY_SHIFTS = ["before", "after", "none"] as const;
const ACCOUNT_GROUPS = ["cash", "emoney", "bank", "card", "investment", "other"] as const;
const TAG_MODES = ["defaultDaily", "mustChoose", "none"] as const;
const COST_TYPES = ["fixed", "variable"] as const;
const TX_TYPES = ["income", "expense", "transfer", "adjustment"] as const;
const TAGS = ["daily", "satisfied", "regret"] as const;
const TX_SOURCES = ["manual", "recurring", "import"] as const;

/** 全レコード共通の項目（id・createdAt・updatedAt・deletedAt） */
function checkBase(v: Rec, at: string): string | null {
  return first(
    reqId(v, "id", at),
    reqIso(v, "createdAt", at),
    reqIso(v, "updatedAt", at),
    v.deletedAt === null || isIsoDateTime(v.deletedAt) ? null : `${at}.deletedAt が null または時刻つきの日時ではありません`,
  );
}

/** 取引のひな形（Transaction から Base・date・source を除いたもの） */
function checkTemplate(t: unknown, at: string): string | null {
  if (!isRecord(t)) return `${at} がオブジェクトではありません`;
  return first(
    reqEnum(t, "type", TX_TYPES, at),
    reqYen(t, "amount", at),
    reqId(t, "accountId", at),
    opt(t, "toAccountId", at, isNonEmptyStr, "文字列"),
    opt(t, "fee", at, isYen, "整数の金額"),
    opt(t, "categoryId", at, isNonEmptyStr, "文字列"),
    reqStr(t, "content", at),
    reqStr(t, "memo", at),
    opt(t, "tag", at, (x) => oneOf(x, TAGS), "daily / satisfied / regret のどれか"),
    opt(t, "tagIds", at, isIdList, "文字列の配列（1つ以上）"),
    checkReimbursement(t, at),
    checkSettles(t, at),
    opt(t, "reserveId", at, isNonEmptyStr, "文字列"),
    opt(t, "estimated", at, isBool, "true/false"),
    opt(t, "reconciledStatementId", at, isNonEmptyStr, "文字列"),
    opt(t, "recurringId", at, isNonEmptyStr, "文字列"),
    opt(t, "payrollId", at, isNonEmptyStr, "文字列"),
    opt(t, "payrollBatchId", at, isNonEmptyStr, "文字列"),
    opt(t, "refunded", at, isYen, "整数の金額"),
    opt(t, "refundOver", at, isYen, "整数の金額"),
    checkRefunds(t, at),
  );
}

/** 返品・キャンセルの返金が指す支出：{ txId: 文字列 }（v3.9.0） */
function checkRefunds(t: Rec, at: string): string | null {
  const s = t.refunds;
  if (s === undefined) return null;
  if (!isRecord(s)) return `${at}.refunds がオブジェクトではありません`;
  return reqId(s, "txId", `${at}.refunds`);
}

function checkReimbursement(t: Rec, at: string): string | null {
  const r = t.reimbursement;
  if (r === undefined) return null;
  if (!isRecord(r)) return `${at}.reimbursement がオブジェクトではありません`;
  const p = `${at}.reimbursement`;
  return first(reqStr(r, "counterparty", p), reqYen(r, "amount", p), opt(r, "settledTxId", p, isNonEmptyStr, "文字列"));
}

/** 返金の収入が指す立替：{ txId: 文字列 } */
function checkSettles(t: Rec, at: string): string | null {
  const s = t.settles;
  if (s === undefined) return null;
  if (!isRecord(s)) return `${at}.settles がオブジェクトではありません`;
  return reqId(s, "txId", `${at}.settles`);
}

const checkAccount: Check = (v, at) => {
  const card = v.card;
  let cardProblem: string | null = null;
  if (card !== undefined) {
    if (!isRecord(card)) cardProblem = `${at}.card がオブジェクトではありません`;
    else {
      const p = `${at}.card`;
      cardProblem = first(reqInt(card, "paymentDay", p), reqEnum(card, "holidayShift", HOLIDAY_SHIFTS, p), reqId(card, "paymentAccountId", p));
    }
  }
  return first(
    reqStr(v, "name", at),
    reqEnum(v, "group", ACCOUNT_GROUPS, at),
    reqInt(v, "order", at),
    reqBool(v, "includeInUsable", at),
    opt(v, "showAdjustmentsInEntries", at, isBool, "true/false"),
    opt(v, "lastCheck", at, isBalanceCheck, "null または { date: YYYY-MM-DD, balance: 整数 }"),
    reqBool(v, "hidden", at),
    reqYen(v, "openingBalance", at),
    cardProblem,
  );
};

const checkCategory: Check = (v, at) =>
  first(
    reqEnum(v, "kind", ["income", "expense"], at),
    v.parentId === null || isNonEmptyStr(v.parentId) ? null : `${at}.parentId が文字列または null ではありません`,
    reqStr(v, "name", at),
    reqInt(v, "order", at),
    reqEnum(v, "tagMode", TAG_MODES, at),
    opt(v, "costType", at, (x) => oneOf(x, COST_TYPES), "fixed / variable のどちらか"),
    opt(v, "monthlyTarget", at, (x) => isYen(x) && x > 0, "1円以上の整数の金額"),
    reqBool(v, "hidden", at),
  );

const checkTransaction: Check = (v, at) =>
  first(
    reqEnum(v, "type", TX_TYPES, at),
    reqDate(v, "date", at),
    reqYen(v, "amount", at),
    reqId(v, "accountId", at),
    opt(v, "toAccountId", at, isNonEmptyStr, "文字列"),
    opt(v, "fee", at, isYen, "整数の金額"),
    opt(v, "categoryId", at, isNonEmptyStr, "文字列"),
    reqStr(v, "content", at),
    reqStr(v, "memo", at),
    opt(v, "tag", at, (x) => oneOf(x, TAGS), "daily / satisfied / regret のどれか"),
    opt(v, "tagIds", at, isIdList, "文字列の配列（1つ以上）"),
    checkReimbursement(v, at),
    checkSettles(v, at),
    opt(v, "reserveId", at, isNonEmptyStr, "文字列"),
    opt(v, "estimated", at, isBool, "true/false"),
    opt(v, "reconciledStatementId", at, isNonEmptyStr, "文字列"),
    opt(v, "recurringId", at, isNonEmptyStr, "文字列"),
    opt(v, "payrollId", at, isNonEmptyStr, "文字列"),
    opt(v, "payrollBatchId", at, isNonEmptyStr, "文字列"),
    reqEnum(v, "source", TX_SOURCES, at),
  );

const checkRecurring: Check = (v, at) => {
  const rule = v.rule;
  let ruleProblem: string | null;
  if (!isRecord(rule)) ruleProblem = `${at}.rule がオブジェクトではありません`;
  else {
    const p = `${at}.rule`;
    const every = rule.every;
    const day = rule.day;
    const isInt = (x: unknown, min: number, max: number) => Number.isSafeInteger(x) && (x as number) >= min && (x as number) <= max;
    let dayProblem: string | null;
    if (every === "week") dayProblem = isInt(day, 1, 7) ? null : `${p}.day が 1（月）〜7（日）の整数ではありません`;
    else dayProblem = isInt(day, 1, 31) || day === "last" ? null : `${p}.day が 1〜31 の整数または "last" ではありません`;
    ruleProblem = first(
      reqEnum(rule, "every", ["month", "nMonths", "year", "week"], p),
      every === "nMonths"
        ? isInt(rule.n, 2, 12)
          ? null
          : `${p}.n が 2〜12 の整数ではありません`
        : opt(rule, "n", p, (x) => Number.isSafeInteger(x), "整数"),
      every === "year"
        ? isInt(rule.month, 1, 12)
          ? null
          : `${p}.month が 1〜12 の整数ではありません`
        : opt(rule, "month", p, (x) => isInt(x, 1, 12), "1〜12 の整数"),
      dayProblem,
    );
  }
  return first(
    checkTemplate(v.template, `${at}.template`),
    ruleProblem,
    reqDate(v, "startDate", at),
    v.endDate === undefined || isLocalDate(v.endDate) ? null : `${at}.endDate が YYYY-MM-DD 形式の実在する日付ではありません`,
    v.generatedThrough === undefined || isLocalDate(v.generatedThrough) ? null : `${at}.generatedThrough が YYYY-MM-DD 形式の実在する日付ではありません`,
    reqEnum(v, "holidayShift", HOLIDAY_SHIFTS, at),
    reqBool(v, "estimated", at),
  );
};

const checkFavorite: Check = (v, at) => first(checkTemplate(v.template, `${at}.template`), reqInt(v, "order", at));

const checkPayroll: Check = (v, at) => {
  let linesProblem: string | null = null;
  if (!Array.isArray(v.lines)) linesProblem = `${at}.lines が配列ではありません`;
  else {
    for (let i = 0; i < v.lines.length && linesProblem === null; i++) {
      const line: unknown = v.lines[i];
      const p = `${at}.lines[${i}]`;
      if (!isRecord(line)) {
        linesProblem = `${p} がオブジェクトではありません`;
      } else if (line.kind === "settlement") {
        linesProblem = first(reqId(line, "lineId", p), reqId(line, "accountId", p), reqStr(line, "label", p), reqYen(line, "amount", p), opt(line, "variable", p, isBool, "true/false"), opt(line, "months", p, isValidPayMonths, "1〜12 の整数の配列（重なりなし・1つ以上）"));
      } else if (line.kind === "pay" || line.kind === "deduction") {
        linesProblem = first(reqId(line, "lineId", p), reqId(line, "categoryId", p), reqStr(line, "label", p), reqYen(line, "amount", p), opt(line, "variable", p, isBool, "true/false"), opt(line, "months", p, isValidPayMonths, "1〜12 の整数の配列（重なりなし・1つ以上）"));
      } else {
        linesProblem = `${p}.kind が pay / deduction / settlement のどれかではありません`;
      }
    }
  }
  let lastProblem: string | null = null;
  if (v.lastAmounts !== undefined) {
    if (!isRecord(v.lastAmounts)) lastProblem = `${at}.lastAmounts がオブジェクトではありません`;
    else {
      for (const [k, val] of Object.entries(v.lastAmounts)) {
        if (!isYen(val)) {
          lastProblem = `${at}.lastAmounts.${k} が整数の金額ではありません`;
          break;
        }
      }
    }
  }
  return first(
    reqStr(v, "name", at),
    reqId(v, "accountId", at),
    Number.isSafeInteger(v.day) && (v.day as number) >= 1 && (v.day as number) <= 31 ? null : `${at}.day が 1〜31 の整数ではありません`,
    reqEnum(v, "holidayShift", HOLIDAY_SHIFTS, at),
    opt(v, "months", at, isValidPayMonths, "1〜12 の整数の配列（重なりなし・1つ以上）"),
    opt(v, "paydayDiffOk", at, isBool, "true/false"),
    linesProblem,
    lastProblem,
  );
};

const checkReserve: Check = (v, at) =>
  first(
    reqStr(v, "name", at),
    opt(v, "targetAmount", at, isYen, "整数の金額"),
    opt(v, "targetMonth", at, isMonthKey, "YYYY-MM 形式"),
    opt(v, "closedAt", at, isIsoDateTime, "時刻つきの日時"),
    opt(v, "repeat", at, isBool, "true/false"),
    opt(v, "purpose", at, (x) => oneOf(x, ["spend", "save"]), "spend か save"),
    opt(v, "monthlyGuide", at, isPositiveYen, "1円以上の整数の金額"),
    opt(v, "oldGuide", at, isYen, "整数の金額"),
    opt(v, "weekFixedBefore", at, isLocalDate, "YYYY-MM-DD 形式"),
    opt(v, "yutori", at, isYutoriSetting, "ゆとりの設定（autoWeekSurplus・subtractOverspend・since）"),
  );

const checkReserveMove: Check = (v, at) =>
  first(
    reqId(v, "reserveId", at),
    reqDate(v, "date", at),
    reqYen(v, "amount", at),
    reqEnum(v, "kind", ["assign", "release", "spend"], at),
    opt(v, "txId", at, isNonEmptyStr, "文字列"),
    opt(v, "weekStart", at, isLocalDate, "YYYY-MM-DD 形式"),
    opt(v, "weekSubtract", at, isBool, "true/false"),
    opt(v, "weekBudget", at, isYen, "整数の金額"),
    opt(v, "transferId", at, isNonEmptyStr, "文字列"),
    opt(v, "counterpartReserveId", at, isNonEmptyStr, "文字列"),
  );

const checkPlanned: Check = (v, at) =>
  first(
    reqStr(v, "name", at),
    isMonthKey(v.month) ? null : `${at}.month が YYYY-MM 形式ではありません`,
    reqYen(v, "amount", at),
    opt(v, "reserveId", at, isNonEmptyStr, "文字列"),
    opt(v, "doneTxId", at, isNonEmptyStr, "文字列"),
    opt(v, "doneAt", at, isIsoDateTime, "時刻つきの日時"),
    opt(v, "repeatMonths", at, (x): x is number => Number.isSafeInteger(x) && (x as number) >= 1 && (x as number) <= 120, "1〜120 の整数（月の数）"),
    opt(v, "nextId", at, isNonEmptyStr, "文字列"),
    opt(v, "partials", at, isPartials, "支払い（txId・1円以上の amount）の配列（重なりなし）"),
  );

const checkPlannedIncome: Check = (v, at) =>
  first(
    reqStr(v, "name", at),
    isMonthKey(v.month) ? null : `${at}.month が YYYY-MM 形式ではありません`,
    reqYen(v, "amount", at),
    opt(v, "accountId", at, isNonEmptyStr, "文字列"),
    opt(v, "doneTxId", at, isNonEmptyStr, "文字列"),
    opt(v, "doneAt", at, isIsoDateTime, "時刻つきの日時"),
  );

const checkBudget: Check = (v, at) => {
  let basisProblem: string | null;
  if (!isRecord(v.basis)) basisProblem = `${at}.basis がオブジェクトではありません`;
  else {
    basisProblem = null;
    for (const [k, val] of Object.entries(v.basis)) {
      // 数字（整数）のほか、予算の決め方（mode）の文字列を持つ
      if (!isYen(val) && !(k === "mode" && (val === "manual" || val === "auto" || val === "daily"))) {
        basisProblem = `${at}.basis.${k} が整数ではありません`;
        break;
      }
    }
  }
  return first(reqEnum(v, "period", ["week", "month"], at), reqDate(v, "start", at), reqDate(v, "end", at), reqYen(v, "amount", at), basisProblem);
};

const checkStatement: Check = (v, at) =>
  first(reqId(v, "cardAccountId", at), reqDate(v, "paymentDate", at), reqYen(v, "actualAmount", at), reqYen(v, "diff", at));

const checkReview: Check = (v, at) => {
  let itemsProblem: string | null = null;
  if (!Array.isArray(v.items)) itemsProblem = `${at}.items が配列ではありません`;
  else {
    for (let i = 0; i < v.items.length && itemsProblem === null; i++) {
      const item: unknown = v.items[i];
      const p = `${at}.items[${i}]`;
      if (!isRecord(item)) itemsProblem = `${p} がオブジェクトではありません`;
      else {
        const cancellation = item.cancellation;
        itemsProblem = first(reqStr(item, "content", p), reqEnum(item, "decision", ["keep", "cancel"], p), reqYen(item, "amount", p));
        if (!itemsProblem && cancellation !== undefined) {
          itemsProblem = isRecord(cancellation) ? first(reqDate(cancellation, "nextDate", p),
            cancellation.confirmedAt === undefined ? null : reqDate(cancellation, "confirmedAt", p),
            cancellation.checkedAt === undefined ? null : reqDate(cancellation, "checkedAt", p)) : `${p}.cancellation が不正です`;
        }
      }
    }
  }
  return first(reqDate(v, "reviewedAt", at), itemsProblem);
};

/** 自分で作るタグ（v3.0.0） */
const checkTagDef: Check = (v, at) => first(reqStr(v, "name", at), reqInt(v, "order", at), reqInt(v, "colorIndex", at), opt(v, "hidden", at, isBool, "true/false"));

const STORE_CHECKS: { [K in DataStoreName]: Check } = {
  accounts: checkAccount,
  categories: checkCategory,
  transactions: checkTransaction,
  recurrings: checkRecurring,
  favorites: checkFavorite,
  payrolls: checkPayroll,
  reserves: checkReserve,
  reserveMoves: checkReserveMove,
  plannedExpenses: checkPlanned,
  plannedIncomes: checkPlannedIncome,
  budgetSnapshots: checkBudget,
  cardStatements: checkStatement,
  subscriptionReviews: checkReview,
  tags: checkTagDef,
};

/** 変換スクリプトが付ける取り込み元（任意）。あれば type・label は文字列 */
function checkSource(s: unknown): string | null {
  if (s === undefined) return null;
  if (!isRecord(s)) return "source がオブジェクトではありません";
  const at = "source";
  const optStr = (key: string) => opt(s, key, at, isStr, "文字列");
  return first(reqStr(s, "type", at), reqStr(s, "label", at), optStr("fileName"), optStr("convertedAt"), optStr("importFrom"));
}

/** 本人用の初期データの印（任意）。あれば label は文字列、createdAt は時刻つきの日時 */
function checkProfile(p: unknown): string | null {
  if (p === undefined) return null;
  if (!isRecord(p)) return "profile がオブジェクトではありません";
  const at = "profile";
  return first(reqStr(p, "label", at), isIsoDateTime(p.createdAt) ? null : `${at}.createdAt が時刻つきの日時ではありません`);
}

/** 日の種類ごとの予算の決め方（日の種類の一覧と割り当て）。形が違えば理由を返す */
function checkDayTypesRule(rule: Rec, at: string): string | null {
  if (!Array.isArray(rule.types) || rule.types.length === 0) return `${at}.types が1つ以上の配列ではありません`;
  const ids: string[] = [];
  for (let i = 0; i < rule.types.length; i++) {
    const t: unknown = rule.types[i];
    const p = `${at}.types[${i}]`;
    if (!isRecord(t)) return `${p} がオブジェクトではありません`;
    const problem = first(reqId(t, "id", p), reqStr(t, "name", p), isYen(t.amount) && (t.amount as number) >= 0 ? null : `${p}.amount が0以上の整数の金額ではありません`);
    if (problem !== null) return problem;
    ids.push(t.id as string);
  }
  if (!isRecord(rule.pattern)) return `${at}.pattern がオブジェクトではありません`;
  const pat = rule.pattern;
  const pp = `${at}.pattern`;
  const idArray = (v: unknown): boolean => Array.isArray(v) && v.every((x: unknown) => typeof x === "string" && ids.includes(x));
  if (pat.kind === "weekday") {
    if (!Array.isArray(pat.byWeekday) || pat.byWeekday.length !== 7 || !idArray(pat.byWeekday)) return `${pp}.byWeekday が日の種類の id 7つの配列ではありません`;
    if (pat.holidayType !== undefined && !(typeof pat.holidayType === "string" && ids.includes(pat.holidayType))) return `${pp}.holidayType が日の種類の id ではありません`;
    return null;
  }
  if (pat.kind === "cycle") {
    if (!isLocalDate(pat.start)) return `${pp}.start が YYYY-MM-DD 形式の実在する日付ではありません`;
    if (!Array.isArray(pat.sequence) || pat.sequence.length === 0 || !idArray(pat.sequence)) return `${pp}.sequence が日の種類の id の1つ以上の配列ではありません`;
    return null;
  }
  return `${pp}.kind が weekday / cycle のどちらかではありません`;
}

/** 日ごとの予算の決め方（任意）。無くてもよい・形が違えばエラー */
function checkBudgetPlans(plans: unknown, at: string): string | null {
  if (plans === undefined) return null;
  if (!Array.isArray(plans)) return `${at}.budgetPlans が配列ではありません`;
  for (let i = 0; i < plans.length; i++) {
    const e: unknown = plans[i];
    const p = `${at}.budgetPlans[${i}]`;
    if (!isRecord(e)) return `${p} がオブジェクトではありません`;
    if (!isLocalDate(e.from) && e.from !== LEGACY_PLAN_FROM) return `${p}.from が YYYY-MM-DD 形式の実在する日付ではありません`;
    if (!isRecord(e.rule)) return `${p}.rule がオブジェクトではありません`;
    const rule = e.rule;
    const rp = `${p}.rule`;
    if (rule.kind === "monthTotal" || rule.kind === "perDay") {
      if (!isYen(rule.amount) || (rule.amount as number) < 0) return `${rp}.amount が0以上の整数の金額ではありません`;
    } else if (rule.kind === "dayTypes") {
      const problem = checkDayTypesRule(rule, rp);
      if (problem !== null) return problem;
    } else return `${rp}.kind が monthTotal / perDay / dayTypes のどれかではありません`;
  }
  return null;
}

/** 日の種類の付け替え（任意）。日付 → 日の種類の id（空でない文字列） */
function checkDayTypeOverrides(v: unknown, at: string): string | null {
  if (v === undefined) return null;
  if (!isRecord(v)) return `${at}.dayTypeOverrides がオブジェクトではありません`;
  for (const [date, id] of Object.entries(v)) {
    if (!isLocalDate(date)) return `${at}.dayTypeOverrides のキー「${date}」が YYYY-MM-DD 形式の実在する日付ではありません`;
    if (!isNonEmptyStr(id)) return `${at}.dayTypeOverrides["${date}"] が空でない文字列ではありません`;
  }
  return null;
}

/** 週の余りの行き先の履歴（任意。v4.9.0）。from の古い順・重なりなしで、行き先はこのファイルの目的別のお金にあるもの */
function checkWeekSurplus(v: unknown, reserveIds: ReadonlySet<unknown>): string | null {
  if (v === undefined) return null;
  const at = "settings.weekSurplus";
  if (!Array.isArray(v)) return `${at} が配列ではありません`;
  let last = "";
  for (let i = 0; i < v.length; i++) {
    const e: unknown = v[i];
    if (!isRecord(e)) return `${at}[${i}] がオブジェクトではありません`;
    if (!isLocalDate(e.from)) return `${at}[${i}].from が YYYY-MM-DD 形式の実在する日付ではありません`;
    if ((e.from as string) <= last) return `${at}[${i}].from が古い順に並んでいません`;
    if (!isBool(e.subtractOverspend)) return `${at}[${i}].subtractOverspend が true/false ではありません`;
    if (e.reserveId !== null && !isNonEmptyStr(e.reserveId)) return `${at}[${i}].reserveId が null または空でない文字列ではありません`;
    if (e.reserveId !== null && !reserveIds.has(e.reserveId)) return `${at}[${i}].reserveId「${String(e.reserveId)}」が目的別のお金（reserves）にありません`;
    last = e.from as string;
  }
  return null;
}

function checkSubscriptionTarget(value: unknown): string | null {
  if (value === undefined) return null;
  if (isRecord(value) && (value.kind === "tag" && typeof value.id === "string"
    || value.kind === "categories" && Array.isArray(value.ids) && value.ids.every((id: unknown) => typeof id === "string"))) return null;
  return "settings.subscriptionTarget が不正です";
}

function checkSettings(s: unknown): string | null {
  if (!isRecord(s)) return "settings がオブジェクトではありません";
  const at = "settings";
  return first(
    Number.isSafeInteger(s.payday) && (s.payday as number) >= 1 && (s.payday as number) <= 31 ? null : `${at}.payday が 1〜31 の整数ではありません`,
    reqEnum(s, "paydayHolidayShift", HOLIDAY_SHIFTS, at),
    reqYen(s, "defenseFund", at),
    reqEnum(s, "budgetMonthBoundary", ["payday", "calendar"], at),
    // 版0.9.0 までのファイルには無い（無ければ auto・null として読む）
    s.yutoriResumeFrom === undefined ? null : reqDate(s, "yutoriResumeFrom", at),
    s.budgetMode === undefined ? null : reqEnum(s, "budgetMode", ["auto", "manual", "none"], at),
    s.monthlyBudget === undefined || s.monthlyBudget === null || (isYen(s.monthlyBudget) && (s.monthlyBudget as number) > 0) ? null : `${at}.monthlyBudget が null または1円以上の整数ではありません`,
    // v1.5.0（日ごとの予算）より前のファイルには無い
    checkBudgetPlans(s.budgetPlans, at),
    checkDayTypeOverrides(s.dayTypeOverrides, at),
    reqEnum(s, "homeMainFigure", ["remaining", "spent"], at),
    reqEnum(s, "weekStart", ["monday", "sunday"], at),
    s.simpleMode === undefined || typeof s.simpleMode === "boolean" ? null : `${at}.simpleMode が true/false ではありません`,
    checkSubscriptionTarget(s.subscriptionTarget),
    opt(s, "subscriptionTargetReset", at, isBool, "true/false"),
    s.recordingFields === undefined ? null : isRecord(s.recordingFields)
      ? first(...(["tags", "memo", "reimbursement"] as const).map((key) => opt(s.recordingFields as Record<string, unknown>, key, at, isBool, "true/false")))
      : "settings.recordingFields が不正です",
    opt(s, "paydayConfigured", at, isBool, "true/false"),
    opt(s, "monthStartAsked", at, isBool, "true/false"),
    s.summaryMonthStart === undefined ? null : reqEnum(s, "summaryMonthStart", ["calendar", "payday"], at),
    opt(s, "hideSummaryAdjustmentByDefault", at, isBool, "true/false"),
    opt(s, "summaryTagSplit", at, isBool, "true/false"),
    s.hiddenSummarySections === undefined || (Array.isArray(s.hiddenSummarySections) && s.hiddenSummarySections.every((key: unknown) => typeof key === "string")) ? null : `${at}.hiddenSummarySections が文字列の配列ではありません`,
    s.summarySectionOrder === undefined || (Array.isArray(s.summarySectionOrder) && s.summarySectionOrder.every((key: unknown) => typeof key === "string")) ? null : `${at}.summarySectionOrder が文字列の配列ではありません`,
    Number.isSafeInteger(s.backupReminderDays) && (s.backupReminderDays as number) >= 0 ? null : `${at}.backupReminderDays が 0 以上の整数ではありません`,
    s.lastBackupAt === null || isIsoDateTime(s.lastBackupAt) ? null : `${at}.lastBackupAt が null または時刻つきの日時ではありません`,
  );
}

/** 読み込んだJSON（parse済み）がバックアップとして正しいか確かめる。だめなら理由を返し、何も保存しない */
export function validateBackup(input: unknown): ValidationResult {
  const fail = (reason: string): ValidationResult => ({ ok: false, reason });
  if (!isRecord(input)) return fail("バックアップファイルの形式ではありません（オブジェクトではありません）");
  let data: Rec = input;
  if (data.app !== BACKUP_APP_NAME) return fail(`おかね感覚のバックアップではありません（app が "${String(data.app)}" です）`);
  if (data.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    return fail(`このバージョンでは読み込めません（schemaVersion が ${String(data.schemaVersion)} です。読めるのは ${BACKUP_SCHEMA_VERSION} だけです）`);
  }
  if (!isIsoDateTime(data.exportedAt)) return fail("exportedAt が時刻つきの日時ではありません");

  // 版2より前に書き出したファイルには subscriptionReviews が無い。空として読む
  if (data.subscriptionReviews === undefined) data = { ...data, subscriptionReviews: [] };
  // 版3より前（DB版2まで）に書き出したファイルには plannedIncomes が無い。空として読む
  if (data.plannedIncomes === undefined) data = { ...data, plannedIncomes: [] };
  // 版3.0.0より前（DB版3まで）に書き出したファイルには tags が無い。空として読む（初めのタグは開いたときに入る）
  if (data.tags === undefined) data = { ...data, tags: [] };
  const sourceProblem = checkSource(data.source);
  if (sourceProblem !== null) return fail(sourceProblem);
  const profileProblem = checkProfile(data.profile);
  if (profileProblem !== null) return fail(profileProblem);

  for (const store of DATA_STORE_NAMES) {
    const list = data[store];
    if (!Array.isArray(list)) return fail(`${store} が配列ではありません`);
    const check = STORE_CHECKS[store];
    const seen = new Set<string>();
    for (let i = 0; i < list.length; i++) {
      const item: unknown = list[i];
      const at = `${store}[${i}]`;
      if (!isRecord(item)) return fail(`${at} がオブジェクトではありません`);
      const problem = first(checkBase(item, at), check(item, at));
      if (problem !== null) return fail(problem);
      const id = item.id as string;
      if (seen.has(id)) return fail(`${at}.id「${id}」が同じ ${store} の中で重複しています`);
      seen.add(id);
    }
  }
  const settingsProblem = checkSettings(data.settings);
  if (settingsProblem !== null) return fail(settingsProblem);
  const surplusProblem = checkWeekSurplus((data.settings as Rec).weekSurplus, new Set((data.reserves as Rec[]).map((r) => r.id)));
  if (surplusProblem !== null) return fail(surplusProblem);

  // 版0.9.0 までのファイルの設定には予算の決め方が無い。自動・金額なしとして読む
  const rawSettings = data.settings as Rec;
  if (rawSettings.budgetMode === undefined || rawSettings.monthlyBudget === undefined) {
    data = { ...data, settings: { ...rawSettings, budgetMode: rawSettings.budgetMode ?? "auto", monthlyBudget: rawSettings.monthlyBudget ?? null } };
  }
  return { ok: true, backup: data as unknown as BackupFile };
}

/** ファイルの文字列からバックアップを読む（JSONとして読めなければ理由を返す） */
export function parseBackup(text: string): ValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: "JSONとして読めませんでした（ファイルが壊れているか、別の種類のファイルです）" };
  }
  return validateBackup(parsed);
}
