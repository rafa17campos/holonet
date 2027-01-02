// The login over HTTP, against a real server: what is closed without it, what
// each role may do, and passkeys made by a small software authenticator.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import type { Account } from "../shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "holonet-login-"));
const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://localhost:${port}`;
/** The same server at another address. */
const other = `http://127.0.0.1:${port}`;
const env = { PATH: process.env.PATH, HOME: dir, HOLONET_DATA_DIR: dir, HOLONET_PORT: String(port), HOLONET_LISTEN_HOST: "127.0.0.1", HOLONET_HOOK_TOKEN: "hook", HOLONET_WEB_DIR: dir, HOLONET_GRAFANA_TOKEN_FILE: join(dir, "grafana.token") };
writeFileSync(env.HOLONET_GRAFANA_TOKEN_FILE, "a token\n");
writeFileSync(join(dir, "index.html"), "<!doctype html>");
const cli = (args: string[], input = "") => execFileSync(process.execPath, ["server/auth.ts", ...args], { input, env, encoding: "utf8" });
cli(["set-password", "alice"], "correct horse battery\n");
// a merge and a launch that the last stop cut in the middle
const cut = new DatabaseSync(join(dir, "holonet.db"));
cut.prepare("INSERT INTO merges (at, user, ref, title, url, status, sure) VALUES (?, 'alice', ?, 't', 'u', 'asked', 1)").run(Date.now(), JSON.stringify({ repo: "acme/app", number: 7, head: "a".repeat(40), base: "main", deleteBranch: true }));
cut.prepare("INSERT INTO jobs (at, user, kind, subject, facts, status) VALUES (?, 'alice', 'updates', '', '{}', 'starting')").run(Date.now());
const server = spawn(process.execPath, ["server/main.ts"], { env, stdio: "ignore" });

const call = (method: string, path: string, o: { cookie?: string; body?: unknown; at?: string; origin?: string } = {}) =>
  fetch((o.at ?? base) + path, {
    method,
    headers: { ...(o.cookie ? { Cookie: o.cookie } : {}), ...(method === "GET" ? {} : { "Content-Type": "application/json", "X-Holonet-Write": "1", Origin: o.origin ?? o.at ?? base }) },
    ...(method === "GET" ? {} : { body: JSON.stringify(o.body ?? {}) }),
  });
const cookieOf = (res: Response) => res.headers.get("set-cookie")!.split(";")[0];

let owner = "";
let agent = "";
before(async () => {
  cli(["set-password", "bot"], "a password for the bot\n");
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/healthz`).then((r) => r.ok, () => false)) break;
    if (i > 100) throw new Error("the server did not start");
    await new Promise((r) => setTimeout(r, 100));
  }
  owner = cookieOf(await call("POST", "/api/login", { body: { user: "alice", password: "correct horse battery" } }));
  agent = cookieOf(await call("POST", "/api/login", { body: { user: "bot", password: "a password for the bot" } }));
});
after(() => server.kill());

test("nothing can be read or changed without a login", async () => {
  for (const path of ["/api/state", "/api/stream", "/api/trends", "/api/digest?since=1", "/api/settings", "/api/vulns?host=a&container=b", "/api/account", "/api/jobs", "/api/merge?id=1", "/api/whatever"]) {
    assert.equal((await call("GET", path)).status, 401, path);
    assert.equal((await call("GET", path, { cookie: "holonet_session=forged" })).status, 401, path);
  }
  for (const [method, path] of [["PUT", "/api/settings"], ["POST", "/api/vex"], ["DELETE", "/api/vex"], ["POST", "/api/passkey/add/options"], ["POST", "/api/passkey/add"], ["POST", "/api/account/forget"], ["POST", "/api/jobs"], ["POST", "/api/jobs/close"], ["POST", "/api/hook"]]) {
    assert.equal((await call(method, path)).status, 401, path);
  }
  assert.deepEqual(await (await call("GET", "/api/me")).json(), { user: null, role: null, accounts: true, launcher: false });
});

test("an agent looks but does not touch the settings; an owner does", async () => {
  assert.equal((await call("GET", "/api/state", { cookie: agent })).status, 200);
  const settings = await (await call("GET", "/api/settings", { cookie: agent })).json();
  assert.equal((await call("PUT", "/api/settings", { cookie: agent, body: settings })).status, 403);
  assert.equal((await call("PUT", "/api/settings", { cookie: owner, body: settings })).status, 200);
  assert.equal((await call("PUT", "/api/settings", { cookie: owner, body: settings, origin: "https://evil.example" })).status, 403);
});

test("what was being done when it stopped is followed, and only an owner sees how it goes", async () => {
  const merge = (id: string, cookie: string) => call("GET", `/api/merge?id=${id}`, { cookie });
  assert.equal((await merge("1", agent)).status, 403);
  assert.equal((await merge("2", owner)).status, 404);
  assert.equal((await merge("", owner)).status, 404);
  assert.deepEqual(await (await merge("1", owner)).json(), { state: "checking", branch: null, error: null });
  for (const table of ["merges", "jobs"]) assert.ok((cut.prepare(`SELECT settle_at FROM ${table}`).get() as { settle_at: number | null }).settle_at, `${table}: resumed when it starts`);
  cut.exec("DELETE FROM merges; DELETE FROM jobs");
  cut.close();
});

// --- a software authenticator -------------------------------------------------------

const b64 = (b: Buffer) => b.toString("base64url");
const sha = (d: string | Buffer) => createHash("sha256").update(d).digest();
interface Key { id: Buffer; pair: { publicKey: KeyObject; privateKey: KeyObject } }
const newKey = (): Key => ({ id: randomBytes(32), pair: generateKeyPairSync("ec", { namedCurve: "P-256" }) });

function authData(rpId: string, flags: number, counter: number, id?: Buffer): Buffer {
  const head = Buffer.alloc(37);
  sha(rpId).copy(head);
  head[32] = flags;
  head.writeUInt32BE(counter, 33);
  if (!id) return head;
  const len = Buffer.alloc(2);
  len.writeUInt16BE(id.length);
  return Buffer.concat([head, Buffer.alloc(16), len, id]);
}
const clientData = (type: string, challenge: string, origin = base) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));

function created(key: Key, challenge: string, o: { flags?: number; origin?: string; rpId?: string } = {}) {
  return { id: b64(key.id), clientData: b64(clientData("webauthn.create", challenge, o.origin)), authData: b64(authData(o.rpId ?? "localhost", o.flags ?? 0x45, 0, key.id)), publicKey: b64(key.pair.publicKey.export({ format: "der", type: "spki" })) };
}
function used(key: Key, challenge: string, o: { flags?: number; origin?: string; rpId?: string; counter?: number; type?: string; signer?: Key } = {}) {
  const cd = clientData(o.type ?? "webauthn.get", challenge, o.origin);
  const ad = authData(o.rpId ?? "localhost", o.flags ?? 0x05, o.counter ?? 0);
  return { id: b64(key.id), clientData: b64(cd), authData: b64(ad), signature: b64(sign("sha256", Buffer.concat([ad, sha(cd)]), (o.signer ?? key).pair.privateKey)) };
}
const loginChallenge = async () => ((await (await call("POST", "/api/passkey/login/options")).json()) as { challenge: string }).challenge;
const passkeyLogin = (body: unknown) => call("POST", "/api/passkey/login", { body });

const phone = newKey();

test("adding a passkey takes a login and a code from the server's machine", async () => {
  const options = (code: string) => call("POST", "/api/passkey/add/options", { cookie: owner, body: { code } });
  assert.equal((await options("AAAAA-AAAAA")).status, 403, "no code was made");
  const code = /: (\w{5}-\w{5})/.exec(cli(["invite", "alice"]))![1];
  assert.equal((await options("AAAAA-AAAAA")).status, 403);
  assert.equal((await call("POST", "/api/passkey/add/options", { cookie: agent, body: { code } })).status, 403, "somebody else's code");
  const ask = async () => ((await (await options(code.toLowerCase())).json()) as { challenge: string }).challenge;
  const add = (body: object, withCode = code) => call("POST", "/api/passkey/add", { cookie: owner, body: { ...body, code: withCode } });
  assert.equal((await add(created(phone, await ask(), { flags: 0x41 }))).status, 400, "nobody was verified");
  assert.equal((await add(created(phone, await ask(), { origin: "https://evil.example" }))).status, 400);
  assert.equal((await add(created(phone, await loginChallenge()))).status, 400, "a challenge for something else");
  assert.equal((await add(created(phone, await ask()), "AAAAA-AAAAA")).status, 400);
  const res = await add(created(phone, await ask()));
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { passkeys: unknown[] }).passkeys.length, 1);
  assert.equal((await options(code)).status, 403, "the code works once");
});

test("five wrong codes void the invitation", async () => {
  const code = /: (\w{5}-\w{5})/.exec(cli(["invite", "bot"]))![1];
  const options = (c: string) => call("POST", "/api/passkey/add/options", { cookie: agent, body: { code: c } });
  for (let i = 0; i < 5; i++) await options("AAAAA-AAAAA");
  assert.equal((await options(code)).status, 403);
});

test("a passkey logs in once per challenge, and only when everything matches", async () => {
  const ch = await loginChallenge();
  const good = used(phone, ch, { counter: 1 });
  const res = await passkeyLogin(good);
  assert.equal(res.status, 200);
  const cookie = cookieOf(res);
  assert.equal((await call("GET", "/api/state", { cookie })).status, 200);
  assert.equal((await passkeyLogin(good)).status, 401, "replayed");
  const bad: [string, Parameters<typeof used>[2]][] = [
    ["another page", { origin: "https://evil.example", counter: 9 }],
    ["another site's key", { rpId: "evil.example", counter: 9 }],
    ["nobody verified", { flags: 0x01, counter: 9 }],
    ["not a login", { type: "webauthn.create", counter: 9 }],
    ["signed by another key", { signer: newKey(), counter: 9 }],
    ["a counter that goes back", { counter: 1 }],
  ];
  for (const [why, o] of bad) assert.equal((await passkeyLogin(used(phone, await loginChallenge(), o))).status, 401, why);
  assert.equal((await passkeyLogin(used(newKey(), await loginChallenge()))).status, 401, "unknown passkey");
  assert.equal((await passkeyLogin(used(phone, b64(randomBytes(32)), { counter: 9 }))).status, 401, "a challenge we never gave");
  // still good after all that, until it is removed
  assert.equal((await passkeyLogin(used(phone, await loginChallenge(), { counter: 2 }))).status, 200);
});

test("with a passkey, others are added and removed from the web; the session alone is not enough", async () => {
  const ask = async (body: object, cookie = owner) => call("POST", "/api/passkey/confirm/options", { cookie, body });
  const challengeFor = async (body: object) => ((await (await ask(body)).json()) as { challenge: string }).challenge;
  const invite = (proof?: unknown, cookie = owner) => call("POST", "/api/passkey/invite", { cookie, body: { proof } });
  const remove = (passkey: string, proof?: unknown) => call("POST", "/api/passkey/remove", { cookie: owner, body: { passkey, proof } });
  const keys = async () => ((await (await call("GET", "/api/account", { cookie: owner })).json()) as { passkeys: { id: string }[] }).passkeys.map((p) => p.id);

  assert.equal((await ask({ for: "invite" }, agent)).status, 403, "no passkey to confirm with");
  assert.equal((await ask({ for: "launch", task: { kind: "exec" } })).status, 403, "an action nobody knows");
  assert.equal((await invite()).status, 403, "only the session");
  assert.equal((await invite(used(phone, await loginChallenge(), { counter: 10 }))).status, 403, "a login is not a confirmation");
  assert.equal((await passkeyLogin(used(phone, await challengeFor({ for: "invite" }), { counter: 10 }))).status, 401, "nor the other way round");
  assert.equal((await invite(used(phone, await challengeFor({ for: "invite" }), { counter: 10 }), agent)).status, 403, "somebody else's");

  const ok = await invite(used(phone, await challengeFor({ for: "invite" }), { counter: 11 }));
  assert.equal(ok.status, 200);
  const { code } = (await ok.json()) as { code: string };
  const options = (await (await call("POST", "/api/passkey/add/options", { cookie: owner, body: { code } })).json()) as { challenge: string };
  const laptop = newKey();
  assert.equal((await call("POST", "/api/passkey/add", { cookie: owner, body: { ...created(laptop, options.challenge), code } })).status, 200);

  // a launch: owners only, and confirmed for that very task
  const web = { kind: "container", host: "server1", name: "web" };
  const start = (task: object, proof?: unknown, cookie = owner) => call("POST", "/api/jobs", { cookie, body: { task, proof, lang: "en" } });
  assert.equal((await start(web, undefined, agent)).status, 403);
  assert.equal((await call("GET", "/api/jobs", { cookie: agent })).status, 403);
  assert.equal((await start(web)).status, 403, "only the session");
  assert.equal((await start({ kind: "updates" }, used(phone, await challengeFor({ for: "launch", task: web }), { counter: 12 }))).status, 403, "confirmed for another task");
  assert.equal((await start(web, used(phone, await challengeFor({ for: "launch", task: web }), { counter: 13 }))).status, 503, "confirmed, but no launcher here");
  assert.deepEqual(((await (await call("GET", "/api/jobs", { cookie: owner })).json()) as { jobs: unknown[] }).jobs, []);

  // a merge: owners only, and confirmed for that very commit
  const pull = { repo: "acme/app", number: 7, head: "a".repeat(40), base: "main", deleteBranch: true };
  const merge = (body: object, proof?: unknown, cookie = owner) => call("POST", "/api/merge", { cookie, body: { pull: body, proof } });
  assert.equal((await merge(pull, undefined, agent)).status, 403);
  assert.equal((await merge(pull)).status, 403, "only the session");
  assert.equal((await merge({ ...pull, repo: "../x/y" })).status, 400);
  assert.equal((await merge({ ...pull, deleteBranch: false }, used(phone, await challengeFor({ for: "merge", pull }), { counter: 14 }))).status, 403, "confirmed with the branch deleted");
  assert.equal((await merge({ ...pull, base: "next" }, used(phone, await challengeFor({ for: "merge", pull }), { counter: 14 }))).status, 403, "confirmed for another branch");
  assert.equal((await merge({ ...pull, head: "b".repeat(40) }, used(phone, await challengeFor({ for: "merge", pull }), { counter: 14 }))).status, 403, "confirmed for another commit");
  assert.equal((await merge(pull, used(phone, await challengeFor({ for: "merge", pull }), { counter: 15 }))).status, 503, "confirmed, but no launcher here");

  // a session of the phone, opened with its passkey
  const onPhone = cookieOf(await passkeyLogin(used(phone, await loginChallenge(), { counter: 16 })));
  assert.equal((await call("GET", "/api/account", { cookie: onPhone })).status, 200);
  const [first, second] = await keys();
  await call("POST", "/api/account/forget", { cookie: owner, body: { passkey: first } });
  assert.equal((await remove(first)).status, 403);
  assert.equal((await remove(first, used(laptop, await challengeFor({ for: "remove", passkey: second })))).status, 403, "confirmed for another one");
  assert.deepEqual(await keys(), [first, second]);
  assert.equal((await remove(first, used(laptop, await challengeFor({ for: "remove", passkey: first })))).status, 200);
  assert.deepEqual(await keys(), [second]);
  assert.equal((await call("GET", "/api/account", { cookie: onPhone })).status, 401, "its sessions go with it");
  assert.equal((await passkeyLogin(used(phone, await loginChallenge(), { counter: 20 }))).status, 401, "removed");
});

test("a stored token only goes to a new address confirmed with a passkey", async () => {
  // nothing listens on these ports
  const [grafanaUrl, elsewhere] = ["http://127.0.0.1:9", "http://127.0.0.1:19"];
  const read = async () => (await (await call("GET", "/api/settings", { cookie: owner })).json()) as Record<string, unknown>;
  const save = async (change: object, proof?: unknown) => {
    const res = await call("PUT", "/api/settings", { cookie: owner, body: { ...(await read()), ...change, proof } });
    return { status: res.status, ...((await res.json()) as { confirm?: boolean }) };
  };
  const ask = async (sources: object) => {
    const res = await call("POST", "/api/passkey/confirm/options", { cookie: owner, body: { for: "sources", sources } });
    return { status: res.status, ...((await res.json()) as { challenge: string }) };
  };
  // the test before left only the laptop: this one gets a key of its own
  const key = newKey();
  const code = /: (\w{5}-\w{5})/.exec(cli(["invite", "alice"]))![1];
  const { challenge } = (await (await call("POST", "/api/passkey/add/options", { cookie: owner, body: { code } })).json()) as { challenge: string };
  assert.equal((await call("POST", "/api/passkey/add", { cookie: owner, body: { ...created(key, challenge), code } })).status, 200);

  const refused = await save({ grafanaUrl });
  assert.deepEqual([refused.status, refused.confirm], [403, true], "only the session");
  assert.equal((await save({ grafanaUrl }, {})).status, 403);
  assert.equal((await save({ grafanaUrl }, used(key, await loginChallenge()))).status, 403, "a login is not a confirmation");
  assert.equal((await save({ grafanaUrl: elsewhere }, used(key, (await ask({ grafanaUrl })).challenge))).status, 403, "confirmed for another address");
  assert.equal((await read()).grafanaUrl, "");
  // written another way, but the same address
  const proof = used(key, (await ask({ grafanaUrl: `${grafanaUrl}/` })).challenge);
  assert.equal((await save({ grafanaUrl }, proof)).status, 200);
  assert.equal((await read()).grafanaUrl, grafanaUrl);
  assert.equal((await save({ grafanaUrl: elsewhere }, proof)).status, 403, "used already");

  assert.equal((await save({ prometheusUrl: "http://127.0.0.1:9" })).status, 200, "gets no token");
  assert.equal((await save({ vulnwatchUrl: elsewhere })).status, 200, "there is no token for it");
  assert.equal((await save({ grafanaUrl: "" })).status, 200, "sent nowhere");
  assert.equal((await save({ grafanaUrl })).status, 403, "and back again");
  assert.equal((await save({ grafanaUrl: "ftp://x" })).status, 400, "not asked for what cannot be saved");
  assert.equal((await ask({ grafanaUrl: "ftp://x" })).status, 403);
});

test("asking for login challenges does not void anybody's", async () => {
  const mine = ((await (await call("POST", "/api/passkey/confirm/options", { cookie: owner, body: { for: "invite" } })).json()) as { challenge: string }).challenge;
  assert.ok(mine);
  const first = await loginChallenge();
  for (let i = 0; i < 600; i += 50) await Promise.all(Array.from({ length: 50 }, loginChallenge));
  const key = newKey();
  const code = /: (\w{5}-\w{5})/.exec(cli(["invite", "bot"]))![1];
  const options = (await (await call("POST", "/api/passkey/add/options", { cookie: agent, body: { code } })).json()) as { challenge: string };
  assert.equal((await call("POST", "/api/passkey/add", { cookie: agent, body: { ...created(key, options.challenge), code } })).status, 200);
  assert.equal((await passkeyLogin(used(key, `${first}=`))).status, 401, "written another way");
  const good = used(key, first);
  assert.equal((await passkeyLogin(good)).status, 200);
  assert.equal((await passkeyLogin(good)).status, 401, "once");
  assert.equal((await passkeyLogin(used(key, first))).status, 401, "even signed again");
});

test("the page cannot be framed, and runs only its own files and Cloudflare's visit counter", async () => {
  const csp = (await call("GET", "/")).headers.get("content-security-policy")!;
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /(^|; )script-src 'self' https:\/\/static\.cloudflareinsights\.com;/);
  assert.doesNotMatch(csp, /unsafe-eval/);
});

test("each passkey is for one address, and only those for this one can confirm", async () => {
  const at = { origin: other, rpId: "127.0.0.1" };
  const cookie = cookieOf(await call("POST", "/api/login", { body: { user: "alice", password: "correct horse battery" } }));
  const ask = (site: string, body: object) => call("POST", "/api/passkey/confirm/options", { cookie, at: site, body }).then(async (r) => ({ status: r.status, ...((await r.json()) as { challenge: string; allow?: string[]; noPasskey?: boolean }) }));
  const view = async (site: string) => (await (await call("GET", "/api/account", { cookie, at: site })).json()) as Account;
  const add = async (key: Key, site: string, o: object) => {
    const code = /: (\w{5}-\w{5})/.exec(cli(["invite", "alice"]))![1];
    const { challenge } = (await (await call("POST", "/api/passkey/add/options", { cookie, at: site, body: { code } })).json()) as { challenge: string };
    assert.equal((await call("POST", "/api/passkey/add", { cookie, at: site, body: { ...created(key, challenge, o), code } })).status, 200);
  };
  const [old, away] = [newKey(), newKey()];
  const [oldId, awayId] = [old, away].map((k) => b64(k.id));
  await add(old, base, {});
  const d = new DatabaseSync(join(dir, "holonet.db"), { timeout: 5000 });
  d.prepare("DELETE FROM passkeys WHERE id != ?").run(oldId);
  assert.equal((await view(base)).passkeys[0].address, "localhost", "kept when it is made");

  // made before the address was kept: tried anywhere, until a use tells
  d.exec("UPDATE passkeys SET rp_id = NULL");
  d.close();
  for (const site of [base, other]) {
    assert.deepEqual((await ask(site, { for: "invite" })).allow, [oldId]);
    assert.deepEqual((await view(site)).passkeyHere, { address: site === base ? "localhost" : "127.0.0.1", usable: true, elsewhere: [] });
  }
  const wrong = used(old, (await ask(other, { for: "invite" })).challenge, { origin: other });
  assert.equal((await call("POST", "/api/passkey/invite", { cookie, at: other, body: { proof: wrong } })).status, 403, "signed for its own address");
  assert.equal((await view(base)).passkeys[0].address, null, "a failed use proves nothing");
  assert.equal((await passkeyLogin(used(old, await loginChallenge()))).status, 200);
  assert.equal((await view(base)).passkeys[0].address, "localhost");

  // now it is known to be for another address: nothing to confirm with at this one
  for (const body of [{ for: "invite" }, { for: "remove", passkey: oldId.slice(0, 16) }, { for: "launch", task: { kind: "updates" } }]) {
    const refused = await ask(other, body);
    assert.deepEqual([refused.status, refused.noPasskey, refused.allow], [403, true, undefined]);
  }
  assert.equal((await ask(other, { for: "whatever" })).noPasskey, undefined, "not the same as an unknown action");
  assert.deepEqual((await view(other)).passkeyHere, { address: "127.0.0.1", usable: false, elsewhere: ["localhost"] });
  assert.deepEqual(((await (await call("GET", "/api/jobs", { cookie, at: other })).json()) as { passkey: unknown }).passkey, { address: "127.0.0.1", usable: false, elsewhere: ["localhost"] });
  assert.deepEqual(await (await call("POST", "/api/passkey/login/options", { at: other })).json().then((o) => Object.keys(o as object)), ["challenge", "rpId"], "nothing about it before the login");

  // one for each: each address asks for its own, and either takes the other away
  await add(away, other, at);
  assert.deepEqual((await view(base)).passkeys.map((p) => p.address), ["localhost", "127.0.0.1"]);
  assert.deepEqual((await ask(base, { for: "invite" })).allow, [oldId]);
  assert.deepEqual((await ask(other, { for: "invite" })).allow, [awayId]);
  const gone = { for: "remove", passkey: oldId.slice(0, 16) };
  const remove = (proof?: unknown) => call("POST", "/api/passkey/remove", { cookie, at: other, body: { ...gone, proof } });
  assert.equal((await remove()).status, 403, "the session alone is not enough");
  const res = await remove(used(away, (await ask(other, gone)).challenge, at));
  assert.equal(res.status, 200);
  assert.deepEqual(((await res.json()) as Account).passkeys.map((p) => p.address), ["127.0.0.1"]);
});

test("an open stream ends when its session is closed elsewhere", { timeout: 40_000 }, async () => {
  const cookie = cookieOf(await call("POST", "/api/login", { body: { user: "alice", password: "correct horse battery" } }));
  const stream = await call("GET", "/api/stream", { cookie });
  assert.equal(stream.status, 200);
  await call("POST", "/api/account/forget", { cookie: owner, body: { others: true } });
  const reader = stream.body!.getReader();
  while (!(await reader.read()).done);
  assert.equal((await call("GET", "/api/stream", { cookie })).status, 401);
});
