// 自分で作るタグ（v3.0.0）を画面で使うための置き場。明細の行などで、タグの名前を毎回読み直さないため。
import { createContext } from "react";
import { getAll } from "./storage";
import { activeTags } from "./tagLogic";
import type { TagDef } from "./types";

/** 使えるタグ（消していない・並び順）。App が読み直して配る */
export const TagDefsContext = createContext<readonly TagDef[]>([]);

export async function loadActiveTags(): Promise<TagDef[]> {
  return activeTags(await getAll("tags"));
}
