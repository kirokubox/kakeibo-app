import type { DayGroup as DayGroupData } from "./periodLogic";
import { formatDateJa, weekdayOf } from "./dateUtils";
import { formatYen } from "./money";
import { TxRow } from "./TxRow";
import type { Category, Id, Transaction } from "./types";

interface Props {
  group: DayGroupData;
  accountNames: ReadonlyMap<Id, string>;
  categories: readonly Category[];
  onSelect: (tx: Transaction) => void;
  /** 資産の明細：明細のid → そのあとの残高 */
  balances?: ReadonlyMap<Id, number>;
  /** 日の収入・支出を出さない（資産の明細） */
  hideSums?: boolean;
  /** この日付より後の明細に「予定」の印を出す（資産の明細で今日を渡す） */
  plannedAfter?: string;
}

/** 1日分のまとまり：見出し（日付・曜日・その日の収入と支出）と、その日の明細の行 */
export function DayGroup({ group, accountNames, categories, onSelect, balances, hideSums, plannedAfter }: Props) {
  const wd = weekdayOf(group.date);
  const tone = wd === 0 ? "sun" : wd === 6 ? "sat" : "";
  return (
    <section className="day-group">
      <h3 className="day-head">
        <span className={`day-title ${tone}`}>
          {/* 「11月25日（水）」。ほかのアプリと同じ書き方（v1.1.0。以前は らくな家計簿の「25 水曜日 2026.11」） */}
          {formatDateJa(group.date)}
        </span>
        {!hideSums && (
          <span className="day-sums">
            {group.income > 0 && <span className="income">{formatYen(group.income)}</span>}
            {group.expense > 0 && <span className="expense">{formatYen(group.expense)}</span>}
          </span>
        )}
      </h3>
      <ul className="list">
        {group.items.map((t) => (
          <li key={t.id}>
            <TxRow tx={t} accountNames={accountNames} categories={categories} onSelect={onSelect} balanceAfter={balances?.get(t.id)} planned={plannedAfter !== undefined && t.date > plannedAfter} />
          </li>
        ))}
      </ul>
    </section>
  );
}
