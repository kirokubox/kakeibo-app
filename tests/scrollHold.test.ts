import assert from "node:assert/strict";
import test from "node:test";
import { extraSpace, heldPosition } from "../src/scrollHold.js";

const VIEW = 500;
const held = { sections: [{ key: "小分類", top: -120 }, { key: "list", top: 430 }], scrollTop: 700 };
const full = new Map([["推移", 300], ["小分類", 580], ["list", 1130]]);
const empty = new Map([["推移", 300], ["list", 560]]);

test("0件の月をはさんで戻ると、初めに見ていた節が同じ高さに戻る", () => {
  assert.equal(heldPosition(held, full, VIEW, 3000).scrollTop, 700);
  // 0件：小分類が消えるので、次に見えていた明細の見出しを同じ高さに残す
  const zero = heldPosition(held, empty, VIEW, 640);
  assert.equal(empty.get("list")! - zero.scrollTop, 430);
  assert.equal(heldPosition(held, full, VIEW, 3000).scrollTop, 700);
});

test("中身が画面より短いときは、画面の余りも含めて空きを足す", () => {
  // 中身300px・画面500px：100pxの位置まで流すには、余り200px＋100px が要る
  assert.equal(extraSpace(100, 500, 300), 300);
  assert.equal(extraSpace(0, 500, 300), 200);
  assert.equal(extraSpace(100, 500, 600), 0);
  const p = heldPosition({ sections: [{ key: "推移", top: 80 }], scrollTop: 220 }, new Map([["推移", 300]]), 900, 640);
  assert.deepEqual(p, { scrollTop: 220, extra: 480 });
});

test("見ていた節が1つも無いときは空きを足さず、行ける所まで。戻ると元の位置へ", () => {
  const deep = { sections: [{ key: "12月1日", top: 20 }], scrollTop: 1800 };
  assert.deepEqual(heldPosition(deep, empty, VIEW, 640), { scrollTop: 140, extra: 0 });
  assert.deepEqual(heldPosition(deep, empty, VIEW, 300), { scrollTop: 0, extra: 0 });
  assert.equal(heldPosition(deep, full, VIEW, 3000).scrollTop, 1800);
});
