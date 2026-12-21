// グラフの棒の選択（v4.8.0）。画面全体の期間と連動する棒と、グラフの中だけで選んだ棒を決める

/** グラフの中だけで選んだ棒。scope は、そのとき画面全体で選んでいた期間 */
export interface LocalPick {
  index: number;
  scope: string;
}

/**
 * 選択中にする棒。無ければ -1（画面全体と同じ期間の棒が無いとき。別の期間の棒を代わりに選ばない）。
 * グラフの中だけの選択は、画面全体の期間が変わったら捨てる。連動しないグラフは、初めに右端を選ぶ
 */
export function selectedBar(count: number, link: { selected: number; scope: string } | undefined, local: LocalPick | null): number {
  const picked = local && local.scope === (link?.scope ?? "") ? local.index : link ? link.selected : count - 1;
  return picked >= 0 && picked < count ? picked : -1;
}
