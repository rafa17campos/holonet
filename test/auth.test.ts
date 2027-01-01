// Accounts: created from the command line only, scrypt hashes, sessions by cookie, throttled failures.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "holonet-auth-"));
process.env.HOLONET_DATA_DIR = dir;
const { account, accountsExist, deviceName, forget, login, loginWait, logout, whoIs } = await import("../server/auth.ts");
const { db } = await import("../server/db.ts");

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
  assert.throws(() => cli(["set-password", "alice"], "short\n"));
  cli(["set-password", "Alice"], "correct horse battery\n");
  const raw = readFileSync(join(dir, "holonet.db"), "latin1");
  assert.match(raw, /alice/);
  assert.match(raw, /scrypt\$32768\$8\$1\$/);
  assert.doesNotMatch(raw, /correct horse/);
  assert.equal(statSync(join(dir, "holonet.db")).mode & 0o777, 0o600);
  assert.equal(accountsExist(), true);
});

test("a login gives a strict session cookie; logout ends it", async () => {
  const res = fakeRes();
  const r = await login("alice", "correct horse battery", none, res);
  assert.deepEqual(r, { ok: true, user: "alice" });
  const set = res.headers["set-cookie"];
  assert.match(set, /^holonet_session=[\w-]{40,}; Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000$/);
  const cookie = set.split(";")[0];
  assert.equal(sessionUser(reqWith(`other=1; ${cookie}`)), "alice");
  assert.equal(sessionUser(reqWith("holonet_session=forged")), null);
  logout(reqWith(cookie), fakeRes());
  assert.equal(sessionUser(reqWith(cookie)), null);
});

test("sessions survive a restart, can be closed from another device, and end with the password", async () => {
  const open = async () => {
    const res = fakeRes();
    assert.equal((await login("alice", "correct horse battery", none, res)).ok, true);
    return res.headers["set-cookie"].split(";")[0];
  };
  const [a, b, c] = [await open(), await open(), await open()];
  const file = readFileSync(join(dir, "holonet.db"), "latin1");
  assert.doesNotMatch(file, new RegExp(a.split("=")[1]), "only hashes on disk");
  const who = whoIs(reqWith(a))!;
  assert.equal(who.role, "owner", "the first account owns the place");
  const other = account(who, "localhost").sessions.find((s) => !s.current)!;
  forget(who, { session: other.id });
  assert.equal([b, c].filter((x) => sessionUser(reqWith(x))).length, 1);
  forget(who, { others: true });
  assert.deepEqual([a, b, c].map((x) => sessionUser(reqWith(x))), ["alice", null, null]);
  cli(["set-password", "alice"], "another long password\n");
  assert.equal(sessionUser(reqWith(a)), null, "a new password closes what was open");
  cli(["set-password", "alice"], "correct horse battery\n");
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
  for (let i = 0; i < 4; i++) assert.equal((await login(i % 2 ? "alice" : "nobody", "wrong password!", none, fakeRes())).ok, false);
  assert.equal(loginWait(), 0, "four free tries");
  await login("alice", "wrong password!", none, fakeRes());
  assert.ok(loginWait() > 0);
  const blocked = await login("alice", "correct horse battery", none, fakeRes());
  assert.equal(blocked.ok, false);
  assert.equal(!blocked.ok && blocked.status, 429, "even the right password waits");
  const log = db().prepare("SELECT action, detail FROM audit").all().map((r) => ({ action: r.action, ...JSON.parse(String(r.detail)) }));
  assert.ok(log.some((e) => e.action === "account_created" && e.account === "alice"));
  assert.equal(log.filter((e) => e.action === "login_failed").length, 5);
});

test("wrong passwords sent all at once do not get past the wait", async () => {
  while (loginWait()) await new Promise((r) => setTimeout(r, 100));
  const all = await Promise.all(Array.from({ length: 12 }, () => login("alice", "wrong password!", none, fakeRes())));
  assert.deepEqual(all.map((r) => (r.ok ? 200 : r.status)).sort(), [401, ...Array(11).fill(429)]);
});

test("getting into one account does not forget the failures of another", async (t) => {
  cli(["set-password", "bot"], "a password for the bot\n");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * 86400_000 });
  assert.equal(loginWait(), 0, "a day without failures forgets them");
  const pass = () => t.mock.timers.tick(loginWait() * 1000);
  const waits: number[] = [];
  for (let i = 0; i < 8; i++) {
    assert.equal((await login("alice", "wrong password!", none, fakeRes())).ok, false);
    waits.push(loginWait());
    pass();
    assert.equal((await login("bot", "a password for the bot", none, fakeRes())).ok, true);
    pass();
  }
  assert.deepEqual(waits, [0, 0, 0, 0, 2, 4, 8, 16]);
  assert.equal((await login("alice", "correct horse battery", none, fakeRes())).ok, true);
  assert.equal((await login("alice", "wrong password!", none, fakeRes())).ok, false);
  assert.equal(loginWait(), 0, "its own login does forget them");
  assert.equal((await login("alice", "correct horse battery", none, fakeRes())).ok, true);
  cli(["remove", "bot"], "");
});

test("how long failures count does not tell which names exist", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 4 * 86400_000 });
  const wrong = async (name: string) => assert.equal((await login(name, "wrong password!", none, fakeRes())).ok, false);
  const pass = (ms: number) => t.mock.timers.tick(ms);
  /** The waits somebody sees who tries these names, the second half hours later. */
  const waits = async (...names: string[]) => {
    // at the same distance from the next halving
    pass(30 * 86400_000 - (Date.now() % (6 * 3600_000)));
    const seen: number[] = [];
    for (const [i, name] of names.entries()) {
      if (i === 6) pass(7 * 3600_000);
      await wrong(name);
      seen.push(loginWait());
      pass(loginWait() * 1000);
    }
    return seen;
  };
  const made = await waits(...Array(12).fill("nobody"));
  assert.deepEqual(made, [0, 0, 0, 0, 2, 4, 0, 2, 4, 8, 16, 32]);
  assert.deepEqual(await waits(...Array.from({ length: 12 }, (_, i) => (i % 2 ? "alice" : "nobody"))), made);
  assert.deepEqual(await waits(...Array(12).fill("alice")), made);

  pass(30 * 86400_000);
  for (let i = 0; i < 4; i++) await wrong("nobody");
  assert.equal((await login("alice", "correct horse battery", none, fakeRes())).ok, true);
  await wrong("nobody");
  assert.equal(loginWait(), 2, "somebody getting in does not forget the made-up ones");
});

test("a failure now and then never adds up to a wait", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 400 * 86400_000 });
  for (let i = 0; i < 40; i++) {
    t.mock.timers.tick(20 * 3600_000);
    assert.equal((await login("alice", "wrong password!", none, fakeRes())).ok, false);
    assert.equal(loginWait(), 0, `number ${i + 1}`);
  }
});

test("removing an account ends its sessions", async () => {
  // a fresh process: the throttle above is per server
  const out = cli(["remove", "alice"], "");
  assert.match(out, /removed alice/);
  assert.equal(accountsExist(), false);
});
