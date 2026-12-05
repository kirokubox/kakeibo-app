import { useEffect, useState } from "react";
import { AccountEditor } from "./AccountEditor";
import { computeBalancesUntil } from "./accountLogic";
import { todayKey } from "./dateUtils";
import { getAll } from "./storage";
import type { Account, AccountGroup, Id } from "./types";

interface Props {
  /** 直す資産。新しく足すときは null */
  accountId: Id | null;
  initialGroup?: AccountGroup;
  /** 閉じる（保存・削除したときはメッセージ付き） */
  onClose: (message?: string) => void;
}

/** 入力・ホーム・見通しの上に重ねる、資産の追加・編集（資産タブに行かず、いまの画面の途中の状態を残したまま直せる。v1.9.0） */
export function AccountEditHost({ accountId, initialGroup, onClose }: Props) {
  const [data, setData] = useState<{ accounts: Account[]; balance: number } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    Promise.all([getAll("accounts"), getAll("transactions")])
      .then(([accounts, transactions]) => {
        if (cancelled) return;
        const active = accounts.filter((a) => a.deletedAt === null);
        const balance = accountId ? (computeBalancesUntil(active, transactions, todayKey()).get(accountId) ?? 0) : 0;
        setData({ accounts, balance });
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "データを開けませんでした"));
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  if (error) {
    return (
      <div className="screen-overlay">
        <p className="notice danger" role="alert">
          {error}
        </p>
        <button type="button" className="text-btn" onClick={() => onClose()}>
          閉じる
        </button>
      </div>
    );
  }
  if (!data) return null;
  const account = accountId ? (data.accounts.find((a) => a.id === accountId && a.deletedAt === null) ?? null) : null;
  return (
    <div className="screen-overlay">
      <AccountEditor account={account} accounts={data.accounts} balance={data.balance} initialGroup={initialGroup} onBack={() => onClose()} onDone={(message) => onClose(message)} />
    </div>
  );
}
