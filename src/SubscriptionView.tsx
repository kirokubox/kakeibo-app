import { useEffect, useMemo, useState } from "react";
import { BottomSheet, ChoiceSheet } from "./BottomSheet";
import { formatMonthDayWeekday } from "./dateUtils";
import { nextOccurrence, ruleLabel } from "./recurrence";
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
  DEFAULT_SUBSCRIPTION_TARGET,
  cancellationChecks,
  nextSubscriptionPayment,
  subscriptionMatcher,
  subscriptionKey,
  latestDecisions,
  monthlyTotal,
  recordDecision,
  summarizeSubscriptions,
} from "./subscriptionLogic";
import { activeTags } from "./tagLogic";
import type { SubscriptionSummary } from "./subscriptionLogic";
import type { ShowToast } from "./Toast";
import type { Category, Id, Recurring, SubscriptionDecision, SubscriptionReview, SubscriptionTarget, TagDef, Transaction } from "./types";

interface Props {
  transactions: readonly Transaction[];
  /** 繰り返し（v1.4.0）：繰り返しの単位でまとめ、まだ明細の無いサブスクの繰り返しも出す。「やめる」で終わりにする */
  recurrings: readonly Recurring[];
  reviews: readonly SubscriptionReview[];
  categories: readonly Category[];
  tags: readonly TagDef[];
  target?: SubscriptionTarget;
  allowTags?: boolean;
  targetReset?: boolean;
  onTarget: (target: SubscriptionTarget) => Promise<void>;
  onRecordExpense: (content: string, amount: number) => void;
  today: string;
  showToast: ShowToast;
  /** 記録したあと（ホームのお知らせなどを読み直してもらう） */
  onChanged: () => void;
}

function dateWithYear(d: string): string {
  return `${d.slice(0, 4)}/${formatMonthDayWeekday(d)}`;
}

/** サブスク見直し：サブスクの分類の一覧で、3か月に1回「続ける／やめる」を記録する */
export function SubscriptionView({ transactions, recurrings, reviews, categories, tags, target = DEFAULT_SUBSCRIPTION_TARGET, allowTags = true, targetReset = false, onTarget, onRecordExpense, today, showToast, onChanged }: Props) {
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<SubscriptionTarget | null>(null);
  const [restoredTarget, setRestoredTarget] = useState(false);
  const [asking, setAsking] = useState<{ summary: SubscriptionSummary; recs: Recurring[]; selected: Id[]; exact: boolean } | null>(null);
  const activeTagDefs = activeTags(tags);
  const missingTag = target.kind === "tag" && (!allowTags || !activeTagDefs.some((tag) => tag.id === target.id));
  const effectiveTarget = missingTag ? DEFAULT_SUBSCRIPTION_TARGET : target;
  const match = useMemo(() => subscriptionMatcher(effectiveTarget, categories, tags), [effectiveTarget, categories, tags]);
  const summaries = useMemo(() => summarizeSubscriptions(transactions, recurrings, today, match), [transactions, recurrings, today, match]);
  const decisions = useMemo(() => latestDecisions(reviews), [reviews]);
  const continued = useMemo(() => new Map(continuedAfterCancel(reviews, transactions, match).map((c) => [c.key, c])), [reviews, transactions, match]);
  const checks = useMemo(() => cancellationChecks(reviews), [reviews]);
  const activeChecks = checks.filter(({ item }) => !item.cancellation!.confirmedAt || (!item.cancellation!.checkedAt && today > item.cancellation!.nextDate));
  const shown = activeSubscriptions(summaries, decisions, new Set(continued.keys()), today)
    .filter((summary) => !activeChecks.some(({ item }) => subscriptionKey(item.content) === summary.key));
  const last = lastReviewDate(reviews);
  const due = isReviewDue(reviews, transactions, today, match);
  const monthly = monthlyTotal(shown, decisions, today);
  const expenseCategories = categories.filter((c) => c.deletedAt === null && c.kind === "expense");
  const parents = expenseCategories.filter((c) => c.parentId === null).sort((a, b) => a.order - b.order);
  const targetLabel = effectiveTarget.kind === "tag" ? activeTagDefs.find((tag) => tag.id === effectiveTarget.id)?.name
    : effectiveTarget === DEFAULT_SUBSCRIPTION_TARGET ? "サブスク" : expenseCategories.filter((c) => effectiveTarget.ids.includes(c.id)).map((c) => c.name).join("、");

  useEffect(() => {
    if (!missingTag || restoredTarget) return;
    setRestoredTarget(true);
    void onTarget(DEFAULT_SUBSCRIPTION_TARGET).catch((error) => showToast(String(error)));
  }, [missingTag, restoredTarget, onTarget, showToast]);

  const save = async (run: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await run();
      onChanged();
    } catch (error) {
      showToast(error instanceof Error ? error.message : "記録できませんでした");
    } finally {
      setBusy(false);
    }
  };

  const decide = async (summary: SubscriptionSummary, decision: SubscriptionDecision, endRecs: readonly Recurring[] = [], candidates = endRecs) => {
    await save(async () => {
      const next = candidates.flatMap((rec) => nextOccurrence(rec, today)?.date ?? []).sort()[0] ?? summary.nextDate;
      const cancellation = decision === "cancel" ? { nextDate: nextSubscriptionPayment(summary.lastDate, today, next) } : undefined;
      const review = recordDecision(await getAll("subscriptionReviews"), today,
        { content: summary.content, decision, amount: summary.amount, ...(cancellation ? { cancellation } : {}) }, () => newBase());
      const ended = endRecs.map((rec) => endRecurringBeforeNext(rec, today)).filter((rec): rec is Recurring => rec !== null);
      await saveStores({ subscriptionReviews: [review], ...(ended.length ? { recurrings: ended } : {}) });
      setAsking(null);
      showToast(decision === "keep" ? "続けると記録しました" : "やめると記録しました");
    });
  };

  const askCancel = (summary: SubscriptionSummary) => {
    const exact = findMatchingRecurrings(recurrings, summary.content, undefined, today).filter((r) => match(r.template));
    if (summary.recurringId) {
      const own = recurrings.find((rec) => rec.id === summary.recurringId);
      if (own && nextOccurrence(own, today)) {
        void decide(summary, "cancel", [own]);
        return;
      }
    }
    const candidates = exact.length ? exact : recurrings.filter((rec) => rec.deletedAt === null && match(rec.template) && nextOccurrence(rec, today));
    if (candidates.length) setAsking({ summary, recs: candidates, selected: exact.map((rec) => rec.id), exact: exact.length > 0 });
    else void decide(summary, "cancel");
  };

  return (
    <section className="card summary-section" aria-label="サブスク見直し">
      <h2>サブスク見直し</h2>
      <div className="segmented" role="group" aria-label="見直しの対象">
        <button type="button" className={`seg${effectiveTarget.kind === "categories" ? " on" : ""}`}
          aria-pressed={effectiveTarget.kind === "categories"} onClick={() => setSelection(effectiveTarget.kind === "categories" ? effectiveTarget : DEFAULT_SUBSCRIPTION_TARGET)}>分類</button>
        {allowTags && <button type="button" className={`seg${effectiveTarget.kind === "tag" ? " on" : ""}`}
          aria-pressed={effectiveTarget.kind === "tag"} onClick={() => setSelection({ kind: "tag", id: effectiveTarget.kind === "tag" ? effectiveTarget.id : "" })}>タグ</button>}
      </div>
      {targetLabel && <p className="field-hint">{targetLabel}</p>}
      {(restoredTarget || targetReset) && <p className="field-hint">
        {allowTags && !targetReset ? "対象のタグが消えたため、初期の分類に戻しました。" : "記録する項目のタグがオフのため、初期の分類に戻しました。"}
      </p>}
      {activeChecks.length > 0 && <ul className="list sub-list">
        {activeChecks.map(({ review, item }) => {
          const cancellation = item.cancellation!;
          const pending = !cancellation.confirmedAt;
          const askPayment = today > cancellation.nextDate && !cancellation.checkedAt;
          const continuedPayment = continued.get(subscriptionKey(item.content));
          const live = findMatchingRecurrings(recurrings, item.content, undefined, today).filter((rec) => match(rec.template));
          const update = (change: Partial<typeof cancellation>, record = false) => save(async () => {
            const items = review.items.map((old) => old === item ? { ...old, cancellation: { ...cancellation, ...change } } : old);
            await saveStores({ subscriptionReviews: [{ ...review, items }] });
            if (record) onRecordExpense(item.content, item.amount);
          });
          return <li className="sub-row" key={item.content}>
            <div className="sub-head"><strong>{item.content}</strong><span className="list-amount">{formatYen(item.amount)}</span></div>
            {continuedPayment && <p className="field-error">やめると決めたあとに支払いがあります（{dateWithYear(continuedPayment.lastDate)}）。</p>}
            {pending && <div className="sub-actions"><span>解約を確かめる</span>
              <button type="button" className="chip" disabled={busy} onClick={() => void update({ confirmedAt: today })}>解約した</button>
            </div>}
            {live.length > 0 && <div className="sub-actions"><span>繰り返しが続いています</span>
              <button type="button" className="chip" disabled={busy} onClick={() => void save(async () => {
                const ended = live.map((r) => endRecurringBeforeNext(r, today)).filter((r): r is Recurring => r !== null);
                await saveStores({ recurrings: ended });
              })}>終わりにする</button>
            </div>}
            {askPayment && <>
              <p>{item.content}の引き落としは止まっていましたか？</p>
              <div className="sub-actions">
                <button type="button" className="chip" disabled={busy} onClick={() => void update({ checkedAt: today, confirmedAt: cancellation.confirmedAt ?? today })}>止まった</button>
                <button type="button" className="chip" disabled={busy} onClick={() => void update({ checkedAt: today }, true)}>まだ払っていた</button>
              </div>
            </>}
          </li>;
        })}
      </ul>}
      <p className="muted small">
        選んだ対象の支出を、繰り返しごと、または内容ごとにまとめています。{REVIEW_INTERVAL_DAYS}日（3か月）に1回、続けるかやめるかを記録します。
        {last ? `最後の見直し：${dateWithYear(last)}。` : "まだ見直していません。"}
      </p>
      {due && <p className="payroll-note review-due">サブスクを見直す時期です</p>}
      {summaries.length === 0 ? (
        <p className="empty-note">この対象の明細はまだありません。</p>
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
                    <button type="button" className={`chip${d?.decision === "keep" ? " on" : ""}`} aria-pressed={d?.decision === "keep"} disabled={busy} onClick={() => void decide(s, "keep")}>
                      続ける
                    </button>
                    <button type="button" className={`chip${d?.decision === "cancel" ? " on" : ""}`} aria-pressed={d?.decision === "cancel"} disabled={busy} onClick={() => askCancel(s)}>
                      やめる
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {selection?.kind === "tag" && (
        activeTagDefs.length ? <ChoiceSheet title="対象のタグ" value={selection.id}
          options={activeTagDefs.map((tag) => ({ value: tag.id, label: tag.name }))}
          onSelect={(id) => void onTarget({ kind: "tag", id }).catch((error) => showToast(String(error)))} onClose={() => setSelection(null)} />
          : <BottomSheet title="対象のタグ" onClose={() => setSelection(null)}><p className="sheet-message">設定からタグを追加できます。</p></BottomSheet>
      )}
      {selection?.kind === "categories" && (
        <BottomSheet title="対象の分類" onClose={() => setSelection(null)}>
          {parents.map((parent) => <div key={parent.id}>
            {[parent, ...expenseCategories.filter((c) => c.parentId === parent.id).sort((a, b) => a.order - b.order)].map((category) => (
              <label key={category.id} className="check-row">
                <input type="checkbox" checked={selection.ids.includes(category.id)}
                  onChange={() => setSelection({ kind: "categories", ids: selection.ids.includes(category.id) ? selection.ids.filter((id) => id !== category.id) : [...selection.ids, category.id] })} />
                <span>{category.parentId ? `　${category.name}` : category.name}</span>
              </label>
            ))}
          </div>)}
          <div className="sheet-actions"><button type="button" className="primary-btn" disabled={!selection.ids.length} onClick={() => {
            void onTarget(selection).then(() => setSelection(null)).catch((error) => showToast(String(error)));
          }}>保存</button></div>
        </BottomSheet>
      )}
      {asking && (
        <BottomSheet title={`「${asking.summary.content}」をやめる`} onClose={() => setAsking(null)}>
          <p className="sheet-message">{asking.exact ? "同じ内容の繰り返しが見つかりました。" : "この中にありますか？"}</p>
          <p className="field-hint">選んだ繰り返しは次の予定日の前日で終わります。</p>
          {asking.recs.map((r) => (
            <label key={r.id} className="check-row">
              <input type="checkbox" checked={asking.selected.includes(r.id)} onChange={() => setAsking({ ...asking,
                selected: asking.selected.includes(r.id) ? asking.selected.filter((id) => id !== r.id) : [...asking.selected, r.id] })} />
              <span className="list-main"><span className="list-name">{r.template.content || "（内容なし）"}</span><span className="list-sub">{ruleLabel(r.rule)}</span></span>
              <span className="list-amount">{formatYen(r.template.amount)}</span>
            </label>
          ))}
          <div className="sheet-actions"><button type="button" className="primary-btn" disabled={busy} onClick={() => {
            const selected = asking.recs.filter((r) => asking.selected.includes(r.id));
            void decide(asking.summary, "cancel", selected, asking.exact ? asking.recs : selected);
          }}>記録する</button></div>
        </BottomSheet>
      )}
    </section>
  );
}
