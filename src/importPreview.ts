import { DATA_STORE_NAMES } from "./types.js";
import type { BackupFile, BackupSource, Base, DataSet, DataStoreName, DataStoreRecords, Id, Reserve, Settings } from "./types.js";

// 追加インポートの差分計算（データ管理方針どおり：既存データを消さない）。
// 同じIDの比較は updatedAt（後のほうが新しい）。論理削除は updatedAt が更新されるので、
// 「削除した」という変更も新しい側が勝つ。

/** 既存データの id → updatedAt */
export type ExistingIndex = { [K in DataStoreName]: Map<string, string> };

export interface StorePlan<T extends Base> {
  /** 既存にないID：新しく足す */
  add: T[];
  /** 同じIDで読み込む側が新しい：更新する */
  update: T[];
  /** 同じIDで updatedAt が同じ：飛ばす */
  same: number;
  /** 同じIDで既存の方が新しい：飛ばす */
  older: number;
  /** 読み込む側の件数 */
  total: number;
}

export type ImportPlan = { [K in DataStoreName]: StorePlan<DataStoreRecords[K]> };

export interface ImportChoice {
  /** 新しく足す */
  add: boolean;
  /** 同じIDで読み込む側が新しいものを更新する */
  update: boolean;
}

export function indexExisting(data: DataSet): ExistingIndex {
  const idx = {} as ExistingIndex;
  for (const name of DATA_STORE_NAMES) {
    const m = new Map<string, string>();
    for (const r of data[name] as Base[]) m.set(r.id, r.updatedAt);
    idx[name] = m;
  }
  return idx;
}

function planStore<T extends Base>(incoming: T[], existing: Map<string, string>): StorePlan<T> {
  const plan: StorePlan<T> = { add: [], update: [], same: 0, older: 0, total: incoming.length };
  for (const rec of incoming) {
    const current = existing.get(rec.id);
    if (current === undefined) {
      plan.add.push(rec);
      continue;
    }
    const a = Date.parse(rec.updatedAt);
    const b = Date.parse(current);
    if (a > b) plan.update.push(rec);
    else if (a === b) plan.same++;
    else plan.older++;
  }
  return plan;
}

/** 検証済みのバックアップと既存データから、ストアごとの差分を出す */
export function planImport(backup: BackupFile, existing: ExistingIndex): ImportPlan {
  const plan = {} as Record<DataStoreName, StorePlan<Base>>;
  for (const name of DATA_STORE_NAMES) {
    plan[name] = planStore(backup[name] as Base[], existing[name]);
  }
  return plan as unknown as ImportPlan;
}

export interface ImportTotals {
  total: number;
  add: number;
  update: number;
  skipped: number;
}

export function totalsOf(plan: ImportPlan): ImportTotals {
  const t: ImportTotals = { total: 0, add: 0, update: 0, skipped: 0 };
  for (const name of DATA_STORE_NAMES) {
    const p = plan[name];
    t.total += p.total;
    t.add += p.add.length;
    t.update += p.update.length;
    t.skipped += p.same + p.older;
  }
  return t;
}

/** 本人の選択にしたがって、実際に書き込むレコードを選ぶ（updatedAt は読み込んだ側のまま保つ） */
export function recordsToWrite(plan: ImportPlan, choice: ImportChoice): { [K in DataStoreName]: DataStoreRecords[K][] } {
  const out = {} as Record<DataStoreName, Base[]>;
  for (const name of DATA_STORE_NAMES) {
    const p = plan[name] as StorePlan<Base>;
    const list: Base[] = [];
    if (choice.add) for (const r of p.add) list.push(r);
    if (choice.update) for (const r of p.update) list.push(r);
    out[name] = list;
  }
  return out as unknown as { [K in DataStoreName]: DataStoreRecords[K][] };
}

/** 取り込み元の説明（変換スクリプトで作ったファイルだけ）。例：「取り込み元：らくな家計簿（2024-01-01以降）・明細 120件」 */
export function sourceNote(source: BackupSource | undefined, transactionCount: number): string | null {
  if (!source) return null;
  const from = source.importFrom ? `（${source.importFrom}以降）` : "";
  return `取り込み元：${source.label}${from}・明細 ${transactionCount.toLocaleString("ja-JP")}件`;
}

/** 本人用の初期データか（`profile` がある）。あると「設定も読み込む」が初期でオンになる */
export function isProfileBackup(backup: Pick<BackupFile, "profile">): boolean {
  return backup.profile !== undefined;
}

/** 「設定も読み込む」の初期値：本人用の初期データのときだけオン */
export function defaultImportSettings(backup: Pick<BackupFile, "profile">): boolean {
  return isProfileBackup(backup);
}

/**
 * 「設定も読み込む」をオンにして実行したあとの設定：ファイルの設定で置き換える。
 * 最後にバックアップを保存した日時（lastBackupAt）だけは、今の端末の値を残す。オフなら null（設定は変えない）。
 */
export function settingsAfterImport(current: Settings, backup: Pick<BackupFile, "settings">, includeSettings: boolean): Settings | null {
  if (!includeSettings) return null;
  return { ...backup.settings, lastBackupAt: current.lastBackupAt };
}

/**
 * 設定も読み込むとき、週の余りの行き先（履歴の全部）のうち、取り込んだあとの端末に無いもの（v4.9.0）。
 * あるまま書くと、次に保存するバックアップが読み込めなくなるので、書く前に確かめて止める。
 * reserves＝今の端末の全部（削除したものも書き出しに入るので数える）、writing＝今回書くもの
 */
export function missingSurplusReserves(next: Pick<Settings, "weekSurplus"> | null, reserves: readonly Reserve[], writing: readonly Reserve[]): Id[] {
  const ids = new Set([...reserves, ...writing].map((r) => r.id));
  return [...new Set((next?.weekSurplus ?? []).flatMap((e) => (e.reserveId !== null && !ids.has(e.reserveId) ? [e.reserveId] : [])))];
}
