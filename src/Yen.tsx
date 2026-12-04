import { formatYen } from "./money";

/** 金額と円を同じ行に保つ表示。 */
export function Yen({ value }: { value: number }) {
  return <span className="yen">{formatYen(value)}</span>;
}
