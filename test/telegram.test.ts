import assert from "node:assert/strict";
import { test } from "node:test";
import { readTelegram } from "../server/telegram.ts";

test("readTelegram reads an env file, and nothing from a half-written one", () => {
  assert.deepEqual(readTelegram('# bot\nTG_BOT_TOKEN="123:abc-DEF_1"\nexport TG_CHAT_ID=-10042\n'), { token: "123:abc-DEF_1", chat: "-10042", topic: null });
  assert.equal(readTelegram("TG_BOT_TOKEN=1:a\nTG_CHAT_ID=-10042\nTG_TOPIC_ID=77\n")?.topic, 77);
  assert.equal(readTelegram("TG_BOT_TOKEN=123:abc\n"), null);
  assert.equal(readTelegram("TG_BOT_TOKEN=../../x\nTG_CHAT_ID=1\n"), null);
  assert.equal(readTelegram(""), null);
});
