// Which files a build is made of: what tells an open page that it is an old one.

import assert from "node:assert/strict";
import { test } from "node:test";

Object.assign(globalThis, { window: { addEventListener: () => undefined } });
const { assetsOf } = await import("../web/src/version.ts");

test("the files of a page: from its HTML or its tags, in any order, and none when it is not ours", () => {
  const html = '<script type="module" crossorigin src="./assets/index-B-HJj_wx.js"></script><link rel="stylesheet" href="./assets/index-BKH.css"><link href="/icon.png">';
  assert.deepEqual(assetsOf(html), ["assets/index-B-HJj_wx.js", "assets/index-BKH.css"]);
  assert.deepEqual(assetsOf("./assets/index-BKH.css\n./assets/index-B-HJj_wx.js\n./assets/index-BKH.css"), assetsOf(html));
  assert.deepEqual(assetsOf('<title>Sign in</title><script src="/src/main.ts"></script>'), []);
});
