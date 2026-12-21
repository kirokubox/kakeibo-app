// 集計の期間を動かしたときの位置合わせの計算（v4.8.0）。上端からの距離はすべて px

/** 期間を動かす前に見えていた節（上から順。押したグラフがあれば先頭）と、画面の中での高さ */
export interface HeldView {
  sections: ReadonlyArray<{ key: string; top: number }>;
  scrollTop: number;
}

/** scrollTop まで流すために、中身の下に足す空き。中身が画面より短いときの余りも数える */
export function extraSpace(scrollTop: number, viewHeight: number, contentHeight: number): number {
  return Math.max(0, Math.ceil(scrollTop + viewHeight - contentHeight));
}

/**
 * 見ていた節を同じ高さに残す位置と、下に足す空き。
 * どの節も無くなったとき（明細の奥を見ていて0件になったなど）は、元の位置に近い所まで。空きは足さない
 */
export function heldPosition(held: HeldView, positions: ReadonlyMap<string, number>, viewHeight: number, contentHeight: number): { scrollTop: number; extra: number } {
  const keep = held.sections.find(({ key }) => positions.has(key));
  if (!keep) return { scrollTop: Math.max(0, Math.min(held.scrollTop, contentHeight - viewHeight)), extra: 0 };
  const scrollTop = Math.max(0, positions.get(keep.key)! - keep.top);
  return { scrollTop, extra: extraSpace(scrollTop, viewHeight, contentHeight) };
}
