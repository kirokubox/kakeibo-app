import { useMemo, useState } from "react";
import { BottomSheet } from "./BottomSheet";
import { formatMonthDayWeekday } from "./dateUtils";
import { ruleLabel } from "./recurrence";
import { formatYen } from "./money";
import { getAll, newBase, saveStores } from "./storage";
import {
  ACTIVE_MONTHS,
  REVIEW_INTERVAL_DAYS,
  activeSubscriptions,
  continuedAfterCancel,
  endRecurringBeforeNext,
  findMatchingRecurrings,
  isReviewDue,
  isStale,
  lastReviewDate,
  SUBSCRIPTION_CATEGORY_IDS,
  latestDecisions,
  monthlyTotal,
  recordDecision,
  summarizeSubscriptions,
} from "./subscriptionLogic";
import type { ShowToast } from "./Toast";
import type { Category, Id, Recurring, SubscriptionDecision, SubscriptionReview, Transaction } from "./types";

interface Props {
  transactions: readonly Transaction[];
  /** 繰り返し（v1.4.0）：繰り返しの単位でまとめ、まだ明細の無いサブスクの繰り返しも出す。「やめる」で終わりにする */
  recurrings: readonly Recurring[];
  reviews: readonly SubscriptionReview[];
  /** 対象の分類の名前を出し、「分類を編集」へ行くため（v1.9.0） */
  categories?: readonly Category[];
  /** その分類の編集を開く（設定の分類へ。戻ると集計へ戻る） */
  onEditCategory?: (categoryId: Id) => void;
  today: string;
  showToast: ShowToast;
  /** 記録したあと（ホームのお知らせなどを読み直してもらう） */
  onChanged: () => void;
}

function dateWithYear(d: string): string {
  return `${d.slice(0, 4)}/${formatMonthDayWeekday(d)}`;
}

/** サブスク見直し：サブスクの分類の一覧で、3か月に1回「続ける／やめる」を記録する */
export function SubscriptionView({ transactions, recurrings, reviews, categories = [], onEditCategory, today, showToast, onChanged }: Props) {
  const [busy, setBusy] = useState(false);
  /** 「やめる」を押したとき、同じ内容の繰り返しが見つかった：終わりにするか聞く */
  const [asking, setAsking] = useState<{ content: string; amount: number; recs: Recurring[]; endThem: boolean } | null>(null);
  const summaries = useMemo(() => summarizeSubscriptions(transactions, recurrings, today), [transactions, recurrings, today]);
  const decisions = useMemo(() => latestDecisions(reviews), [reviews]);
  const continued = useMemo(() => new Map(continuedAfterCancel(reviews, transactions).map((c) => [c.key, c])), [reviews, transactions]);
  // 一覧は今払っているものだけ（v1.4.0）。やめたもの・3か月以上払っていないものは出さない（データは消さない）
  const shown = useMemo(() => activeSubscriptions(summaries, decisions, new Set(continued.keys()), today), [summaries, decisions, continued, today]);
  const recById = useMemo(() => new Map(recurrings.map((r) => [r.id, r])), [recurrings]);
  /** 見直しの対象の分類（初期分類のサブスク。本人が名前を変えても同じIDで探す） */
  const subCategory = categories.find((c) => c.deletedAt === null && SUBSCRIPTION_CATEGORY_IDS.includes(c.id));
  const last = lastReviewDate(reviews);
  const due = isReviewDue(reviews, transactions, today);
  const monthly = monthlyTotal(shown, decisions, today);

  /** 「やめる」：繰り返しの単位のものは、その繰り返しをそのまま終わりにする（v1.4.0）。
   *  内容でまとめたものは、同じ内容・同じ分類の終わっていない繰り返しがあれば聞く。なければそのまま記録 */
  const askCancel = async (content: string, amount: number, categoryId: Id | undefined, recurringId?: Id) => {
    if (busy) return;
    const rec = recurringId ? recById.get(recurringId) : undefined;
    if (rec) {
      await decide(content, amount, "cancel", [rec]);
      return;
    }
    try {
      const recs = findMatchingRecurrings(await getAll("recurrings"), content, categoryId, today);
      if (recs.length > 0) {
        setAsking({ content, amount, recs, endThem: true });
        return;
      }
    } catch {
      // 繰り返しを読めなかったときは、記録だけ行う
    }
    await decide(content, amount, "cancel");
  };

  const decide = async (content: string, amount: number, decision: SubscriptionDecision, endRecs: readonly Recurring[] = []) => {
    if (busy) return;
    setBusy(true);
    try {
      const rec = recordDecision(reviews, today, { content, decision, amount }, () => newBase());
      const ended = endRecs.map((r) => endRecurringBeforeNext(r, today)).filter((r): r is Recurring => r !== null);
      await saveStores({ subscriptionReviews: [rec], ...(ended.length > 0 ? { recurrings: ended } : {}) });
      showToast(
        decision === "keep" ? `「${content}」は続けると記録しました` : ended.length > 0 ? `「${content}」はやめると記録し、繰り返しも終わりにしました` : `「${content}」はやめると記録しました`,
      );
      onChanged();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "記録できませんでした");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card summary-section" aria-label="サブスク見直し">
      <h2>サブスク見直し</h2>
      <p className="muted small">
        サブスクの分類の支出を、繰り返しから作ったものは繰り返しごと、それ以外は内容ごとにまとめています。{REVIEW_INTERVAL_DAYS}日（3か月）に1回、続けるかやめるかを記録します。
        {last ? `最後の見直し：${dateWithYear(last)}。` : "まだ見直していません。"}
      </p>
      {due && <p className="payroll-note review-due">サブスクを見直す時期です</p>}
      {summaries.length === 0 ? (
        <div className="empty-note">
          <p>サブスクの分類{subCategory ? `（${subCategory.name}）` : ""}の明細はまだありません。</p>
          {subCategory && onEditCategory && (
            <button type="button" className="secondary-btn" onClick={() => onEditCategory(subCategory.id)}>
              分類を編集
            </button>
          )}
        </div>
      ) : shown.length === 0 ? (
        <p className="empty-note">今払っているサブスクはありません。</p>
      ) : (
        <>
          <p className="field-hint">毎月続いているものの合計の目安：{formatYen(monthly)}／年換算 {formatYen(monthly * 12)}（やめると記録したものは除く）</p>
          <p className="field-hint">今払っているものだけを出しています（やめると記録したもの・最後の支払いから{ACTIVE_MONTHS}か月以上たったものは出しません。明細は残ります）。</p>
          <ul className="list sub-list">
            {shown.map((s) => {
              const d = decisions.get(s.key);
              const cont = continued.get(s.key);
              return (
                <li key={s.groupId} className={`sub-row${d?.decision === "cancel" && !cont ? " dim" : ""}`}>
                  <div className="sub-head">
                    <span className="list-name">{s.content}</span>
                    <span className="list-amount">{formatYen(s.amount)}</span>
                  </div>
                  <p className="list-sub">
                    {s.count === 0
                      ? `${s.monthly ? "毎月" : "繰り返し"}・まだ明細なし`
                      : `${s.monthly ? (isStale(s.lastDate, today) ? "毎月だった（最近は払っていない）" : "毎月") : "毎月ではない"}・最後に払った日 ${dateWithYear(s.lastDate)}・${s.count}回`}
                    {s.nextDate ? `・次は ${dateWithYear(s.nextDate)}` : ""}
                    {d ? `・${dateWithYear(d.reviewedAt)}に「${d.decision === "keep" ? "続ける" : "やめる"}」` : ""}
                  </p>
                  {cont && <p className="field-error">やめると決めたのに続いています（決めた日 {dateWithYear(cont.decidedAt)}、最後の支払い {dateWithYear(cont.lastDate)}）。解約できているか確かめてください。</p>}
                  <div className="sub-actions" role="group" aria-label={`${s.content}を続けるか`}>
                    <button type="button" className={`chip${d?.decision === "keep" ? " on" : ""}`} aria-pressed={d?.decision === "keep"} disabled={busy} onClick={() => void decide(s.content, s.amount, "keep")}>
                      続ける
                    </button>
                    <button type="button" className={`chip${d?.decision === "cancel" ? " on" : ""}`} aria-pressed={d?.decision === "cancel"} disabled={busy} onClick={() => void askCancel(s.content, s.amount, s.categoryId, s.recurringId)}>
                      やめる
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {asking && (
        <BottomSheet title={`「${asking.content}」をやめる`} onClose={() => setAsking(null)}>
          <p className="sheet-message">同じ内容の繰り返しが見つかりました。</p>
          <ul className="list">
            {asking.recs.map((r) => (
              <li key={r.id} className="list-row static">
                <span className="list-main">
                  <span className="list-name">{r.template.content || "（内容なし）"}</span>
                  <span className="list-sub">{ruleLabel(r.rule)}</span>
                </span>
                <span className="list-amount">{formatYen(r.template.amount)}</span>
              </li>
            ))}
          </ul>
          <label className="check-row">
            <input type="checkbox" checked={asking.endThem} onChange={(e) => setAsking({ ...asking, endThem: e.target.checked })} />
            <span>この繰り返しも終わりにする（終わりの日は次の予定日の前日。作り済みの明細は残します）</span>
          </label>
          <div className="sheet-actions">
            <button type="button" className="secondary-btn" onClick={() => setAsking(null)}>
              やめる
            </button>
            <button
              type="button"
              className="primary-btn"
              disabled={busy}
              onClick={() => {
                const a = asking;
                void decide(a.content, a.amount, "cancel", a.endThem ? a.recs : []).then(() => setAsking(null));
              }}
            >
              記録する
            </button>
          </div>
        </BottomSheet>
      )}
    </section>
  );
}
