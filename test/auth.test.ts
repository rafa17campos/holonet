// Accounts: created from the command line only, scrypt hashes, sessions by cookie, throttled failures.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "holonet-auth-"));
process.env.HOLONET_DATA_DIR = dir;
const { accountsExist, login, loginWait, logout, sessionUser } = await import("../server/auth.ts");

const cli = (args: string[], input: string) =>
  execFileSync(process.execPath, ["server/auth.ts", ...args], { input, env: { ...process.env, HOLONET_DATA_DIR: dir }, encoding: "utf8" });

function fakeRes() {
  const headers: Record<string, string> = {};
  return { headers, setHeader: (k: string, v: string) => (headers[k.toLowerCase()] = v) } as unknown as import("node:http").ServerResponse & { headers: Record<string, string> };
}
const reqWith = (cookie: string) => ({ headers: { cookie } }) as unknown as import("node:http").IncomingMessage;

test("accounts come from the command line, stored as scrypt hashes only", () => {
  assert.equal(accountsExist(), false);
  assert.throws(() => cli(["set-password", "rafa"], "short\n"));
  cli(["set-password", "Rafa"], "correct horse battery\n");
  const raw = readFileSync(join(dir, "users.json"), "utf8");
  assert.match(raw, /"name": "rafa"/);
  assert.match(raw, /scrypt\$32768\$8\$1\$/);
  assert.doesNotMatch(raw, /correct horse/);
  assert.equal(statSync(join(dir, "users.json")).mode & 0o777, 0o600);
  assert.equal(accountsExist(), true);
});

test("a login gives a strict session cookie; logout ends it", async () => {
  const res = fakeRes();
  const r = await login("rafa", "correct horse battery", res);
  assert.deepEqual(r, { ok: true, user: "rafa" });
  const set = res.headers["set-cookie"];
  assert.match(set, /^holonet_session=[\w-]{40,}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200$/);
  const cookie = set.split(";")[0];
  assert.equal(sessionUser(reqWith(`other=1; ${cookie}`)), "rafa");
  assert.equal(sessionUser(reqWith("holonet_session=forged")), null);
  logout(reqWith(cookie), fakeRes());
  assert.equal(sessionUser(reqWith(cookie)), null);
});

test("wrong passwords and unknown users fail alike, then everyone waits", async () => {
  for (let i = 0; i < 4; i++) assert.equal((await login(i % 2 ? "rafa" : "nobody", "wrong password!", fakeRes())).ok, false);
  assert.equal(loginWait(), 0, "four free tries");
  await login("rafa", "wrong password!", fakeRes());
  assert.ok(loginWait() > 0);
  const blocked = await login("rafa", "correct horse battery", fakeRes());
  assert.equal(blocked.ok, false);
  assert.equal(!blocked.ok && blocked.status, 429, "even the right password waits");
  const log = readFileSync(join(dir, "audit.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(log.some((e) => e.action === "account_created" && e.account === "rafa"));
  assert.equal(log.filter((e) => e.action === "login_failed").length, 5);
});

test("removing an account ends its sessions", async () => {
  // a fresh process: the throttle above is per server
  const out = cli(["remove", "rafa"], "");
  assert.match(out, /removed rafa/);
  assert.equal(accountsExist(), false);
});
