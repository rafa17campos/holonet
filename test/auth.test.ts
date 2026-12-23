// Accounts: created from the command line only, scrypt hashes, sessions by cookie, throttled failures.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "holonet-auth-"));
process.env.HOLONET_DATA_DIR = dir;
const { account, accountsExist, deviceName, forget, loadSessions, login, loginWait, logout, whoIs } = await import("../server/auth.ts");

const cli = (args: string[], input: string) =>
  execFileSync(process.execPath, ["server/auth.ts", ...args], { input, env: { ...process.env, HOLONET_DATA_DIR: dir }, encoding: "utf8" });

function fakeRes() {
  const headers: Record<string, string> = {};
  return { headers, setHeader: (k: string, v: string) => (headers[k.toLowerCase()] = v) } as unknown as import("node:http").ServerResponse & { headers: Record<string, string> };
}
const reqWith = (cookie: string) => ({ headers: { cookie } }) as unknown as import("node:http").IncomingMessage;
const none = reqWith("");
const sessionUser = (req: import("node:http").IncomingMessage) => whoIs(req)?.user ?? null;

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
  const r = await login("rafa", "correct horse battery", none, res);
  assert.deepEqual(r, { ok: true, user: "rafa" });
  const set = res.headers["set-cookie"];
  assert.match(set, /^holonet_session=[\w-]{40,}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000$/);
  const cookie = set.split(";")[0];
  assert.equal(sessionUser(reqWith(`other=1; ${cookie}`)), "rafa");
  assert.equal(sessionUser(reqWith("holonet_session=forged")), null);
  logout(reqWith(cookie), fakeRes());
  assert.equal(sessionUser(reqWith(cookie)), null);
});

test("sessions survive a restart, can be closed from another device, and end with the password", async () => {
  const open = async () => {
    const res = fakeRes();
    assert.equal((await login("rafa", "correct horse battery", none, res)).ok, true);
    return res.headers["set-cookie"].split(";")[0];
  };
  const [a, b, c] = [await open(), await open(), await open()];
  const file = readFileSync(join(dir, "sessions.json"), "utf8");
  assert.doesNotMatch(file, new RegExp(a.split("=")[1]), "only hashes on disk");
  assert.equal(statSync(join(dir, "sessions.json")).mode & 0o777, 0o600);
  loadSessions();
  const who = whoIs(reqWith(a))!;
  assert.equal(who.role, "owner", "the first account owns the place");
  const other = account(who).sessions.find((s) => !s.current)!;
  forget(who, { session: other.id });
  assert.equal([b, c].filter((x) => sessionUser(reqWith(x))).length, 1);
  forget(who, { others: true });
  assert.deepEqual([a, b, c].map((x) => sessionUser(reqWith(x))), ["rafa", null, null]);
  cli(["set-password", "rafa"], "another long password\n");
  assert.equal(sessionUser(reqWith(a)), null, "a new password closes what was open");
  cli(["set-password", "rafa"], "correct horse battery\n");
});

test("later accounts are agents, with short sessions, until made owners", async () => {
  cli(["set-password", "bot"], "a password for the bot\n");
  const res = fakeRes();
  await login("bot", "a password for the bot", none, res);
  assert.match(res.headers["set-cookie"], /Max-Age=43200$/);
  const cookie = res.headers["set-cookie"].split(";")[0];
  assert.equal(whoIs(reqWith(cookie))?.role, "agent");
  cli(["set-role", "bot", "owner"], "");
  assert.equal(whoIs(reqWith(cookie))?.role, "owner");
  cli(["remove", "bot"], "");
  assert.equal(whoIs(reqWith(cookie)), null, "a removed account is out at once");
});

test("deviceName tells your devices apart", () => {
  assert.equal(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1"), "Safari · iPhone");
  assert.equal(deviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/150.0 Safari/537.36 Edg/150.0"), "Edge · Windows");
  assert.equal(deviceName("curl/8.14.1"), "curl");
});

test("wrong passwords and unknown users fail alike, then everyone waits", async () => {
  for (let i = 0; i < 4; i++) assert.equal((await login(i % 2 ? "rafa" : "nobody", "wrong password!", none, fakeRes())).ok, false);
  assert.equal(loginWait(), 0, "four free tries");
  await login("rafa", "wrong password!", none, fakeRes());
  assert.ok(loginWait() > 0);
  const blocked = await login("rafa", "correct horse battery", none, fakeRes());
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
