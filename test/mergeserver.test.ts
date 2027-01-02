// Merging as the server sees it: a stand-in launcher on a socket, GitHub's
// answers made up, and a passkey signed here.

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "holonet-mergeserver-"));
process.env.HOLONET_DATA_DIR = dir;
process.env.HOLONET_GITHUB_TOKEN_FILE = join(dir, "github.token");
process.env.HOLONET_GRAFANA_TOKEN_FILE = join(dir, "github.token");
process.env.HOLONET_LAUNCHER_SOCKET = join(dir, "l.sock");
writeFileSync(join(dir, "telegram"), "TG_BOT_TOKEN=1:t\nTG_CHAT_ID=1\n");
writeFileSync(join(dir, "github.token"), "x");
const { CONFIG } = await import("../server/config.ts");
const { confirmChallenge } = await import("../server/auth.ts");
const { db } = await import("../server/db.ts");
const { refreshPulls } = await import("../server/github.ts");
const { jobs, launch, resumeJobs, settleJobs } = await import("../server/jobs.ts");
const { mergePull, mergeState, resumeMerges, settleMerges } = await import("../server/merge.ts");
const { saveSettings, settings } = await import("../server/settings.ts");
const { pacer } = await import("../server/settle.ts");
const { refreshInfra, snapshot } = await import("../server/state.ts");

const site = { origin: "http://localhost", rpId: "localhost" };
const who = { user: "alice", role: "owner", session: "s" } as Parameters<typeof mergePull>[0];
const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const id = randomBytes(32).toString("base64url");
db().prepare("INSERT INTO users (name, role, hash, created_at) VALUES ('alice', 'owner', 'x', 1)").run();
db().prepare("INSERT INTO passkeys (id, user, rp_id, key, counter, name, created_at) VALUES (?, 'alice', 'localhost', ?, 0, 'test', 1)").run(id, keys.publicKey.export({ format: "der", type: "spki" }).toString("base64"));

const sha = (d: string | Buffer) => createHash("sha256").update(d).digest();
/** Says yes to exactly this. */
const yes = (pull: object) => confirm({ for: "merge", pull });
function confirm(action: Record<string, unknown>) {
  const asked = confirmChallenge(who, action, site);
  assert.ok("challenge" in asked);
  const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: asked.challenge, origin: site.origin, crossOrigin: false }));
  const authData = Buffer.concat([sha(site.rpId), Buffer.from([5, 0, 0, 0, 0])]);
  return { id, clientData: clientData.toString("base64url"), authData: authData.toString("base64url"), signature: sign("sha256", Buffer.concat([authData, sha(clientData)]), keys.privateKey).toString("base64url") };
}

/** null: it never answers. */
let answer: [number, object] | null = [200, { merged: true, branch: "deleted" }];
let sessions: object[] | null = [];
let broken = false;
/** One from before it dropped what is asked too late; null: one that does not even say what it is. */
let older: boolean | null = false;
const asked: unknown[] = [];
const launcher = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/sessions" && broken) return void res.writeHead(502).end('{"error":"claude is broken"}');
  if (req.url === "/sessions") return void res.writeHead(sessions ? 200 : 404).end(JSON.stringify(sessions ? { sessions } : { error: "not found" }));
  if (older === null && req.method === "GET") return;
  const [status, out] = req.method === "GET" ? [200, { owners: ["acme"], deploys: ["acme/app"], ...(older ? {} : { deadlines: true }) }] : (asked.push(JSON.parse(body)), answer ?? []);
  if (!status) return;
  res.writeHead(status).end(JSON.stringify(out));
});
before(() => once(launcher.listen(process.env.HOLONET_LAUNCHER_SOCKET), "listening"));
after(() => (launcher.closeAllConnections(), launcher.close()));

const head = "a".repeat(40);
const pull = { repo: "acme/app", number: 7, head, base: "main", deleteBranch: true };
const node = (number: number, over = {}) => ({ number, title: "Tidy", url: `https://github.com/acme/app/pull/${number}`, state: "OPEN", updatedAt: "2026-01-01T00:00:00Z", mergeable: "MERGEABLE", headRefOid: head, baseRefName: "main", statusCheckRollup: { state: "SUCCESS" }, ...over });
const github = (nodes: object[]) => Response.json({ data: { viewer: { repositories: { nodes: [{ nameWithOwner: "acme/app", deleteBranchOnMerge: false, pullRequests: { nodes } }, { nameWithOwner: "other/app", pullRequests: { nodes: [node(1, { url: "u" })] } }] } } } });
const merge = (ref: object) => mergePull(who, { pull: ref, proof: yes(ref) }, site);
const log = () => (db().prepare("SELECT action, detail FROM audit ORDER BY id DESC LIMIT 1").get() as { action: string; detail: string });

test("only what is on the list, as it is on the list, reaches the launcher", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", async () => github([node(7), node(8, { baseRefName: "feature" }), node(9, { statusCheckRollup: { state: "PENDING" } }), node(10, { isCrossRepository: true })]));
  await refreshPulls();
  assert.deepEqual(snapshot().pulls.map((p) => [p.repo, p.number, p.merge]), [["acme/app", 7, "deploys"], ["acme/app", 8, "merges"], ["acme/app", 9, "deploys"], ["acme/app", 10, null], ["other/app", 1, null]]);
  for (const [ref, why] of [[{ ...pull, number: 5 }, /not open/], [{ ...pull, head: "b".repeat(40) }, /new commits/], [{ ...pull, base: "next" }, /another branch/], [{ ...pull, number: 9 }, /not ready/], [{ ...pull, number: 10 }, /not ready/], [{ ...pull, repo: "other/app", number: 1 }, /not ready/]] as const) await assert.rejects(merge(ref), (err) => (err as { status: number }).status === 409 && why.test((err as Error).message));
  await assert.rejects(mergePull(who, { pull, proof: yes({ ...pull, deleteBranch: false }) }, site), /not confirmed/);
  assert.deepEqual(asked, []);
});

test("what the launcher says is told and written down, and what is merged does not come back", async (ctx) => {
  let late!: (r: Response) => void;
  const fetched = ctx.mock.method(globalThis, "fetch", async () => github([node(7)]));
  await refreshPulls();
  answer = [409, { error: "it has conflicts" }];
  await assert.rejects(merge(pull), /it has conflicts/);
  assert.equal(log().action, "merge_failed");
  assert.equal(snapshot().pulls.length, 2);

  // GitHub was asked before the merge and answers after it
  fetched.mock.mockImplementation(() => new Promise<Response>((r) => (late = r)));
  const round = refreshPulls();
  while (!late) await new Promise((r) => setTimeout(r, 5));
  answer = [200, { merged: true, branch: "deleted" }];
  assert.deepEqual(await merge(pull), { merged: true, branch: "deleted" });
  const { deadline, ...sent } = asked.at(-1) as { deadline: number };
  assert.deepEqual(sent, pull);
  assert.ok(Math.abs(deadline - Date.now() - CONFIG.launcherWaitMs) < 5000, "and until when it is waited for");
  assert.equal(log().action, "pull_merged");
  late(github([node(7)]));
  await round;
  assert.deepEqual(snapshot().pulls.map((p) => p.repo), ["other/app"]);
});

// --- the launcher does not say how it went ------------------------------------------------

const DEF = { wait: CONFIG.launcherWaitMs, late: CONFIG.launcherLateMs };
const hurry = (late: number) => Object.assign(CONFIG, { launcherWaitMs: 150, launcherLateMs: late });
after(() => Object.assign(CONFIG, { launcherWaitMs: DEF.wait, launcherLateMs: DEF.late }));
/** What GitHub and Telegram are, and what is told to the second. */
const told: string[] = [];
const world = { now: {} as object | null, down: false };
const answers = (number: number) => async (url: string | URL, o: { body: string }) => {
  if (String(url).includes("telegram")) return told.push(JSON.parse(o.body).text), Response.json({});
  if (!o.body.includes(`pullRequest(number: ${number})`)) return github([node(number)]);
  return world.down ? new Response("", { status: 502 }) : Response.json({ data: { repository: { pullRequest: { isInMergeQueue: false, autoMergeRequest: null, ...world.now } } } });
};
const HOUR = 3600_000;
const actions = () => (db().prepare("SELECT action FROM audit ORDER BY id").all() as { action: string }[]).map((r) => r.action);

test("a merge nobody said the end of is looked up on GitHub, and only then written down", async (ctx) => {
  Object.assign(world, { now: { state: "OPEN", headRefOid: head }, down: false });
  ctx.mock.method(globalThis, "fetch", answers(12));
  CONFIG.telegramFile = join(dir, "telegram");
  const ref = { ...pull, number: 12 };
  const ask = async () => {
    await refreshPulls();
    const got = await merge(ref);
    assert.ok("checking" in got, "not known is not failed");
    return got.checking;
  };
  const before = actions().length;
  const since = () => actions().slice(before);
  hurry(60_000);
  answer = null;
  const asking = ask();
  while (!asked.some((a) => (a as { number: number }).number === 12)) await new Promise((r) => setTimeout(r, 5));
  assert.equal(snapshot().pulls.find((p) => p.number === 12)!.merging, true, "with the launcher still at it");
  const id = await asking;
  assert.deepEqual(since(), ["merge_checking"]);
  await settleMerges();
  assert.equal(mergeState(id)!.state, "checking", "still open, and there is time left");
  await assert.rejects(merge(ref), /not known yet/, "not twice");
  const row = () => snapshot().pulls.find((p) => p.number === 12);
  assert.equal(row()!.merging, true, "on any page, also after a reload");
  world.down = true;
  await settleMerges();
  assert.equal(mergeState(id)!.state, "checking", "GitHub not answering says nothing");
  world.down = false;
  world.now = { state: "MERGED", headRefOid: head };
  await settleMerges();
  assert.deepEqual(mergeState(id), { state: "merged", branch: "unknown", error: null });
  assert.deepEqual(since(), ["merge_checking", "pull_merged"]);
  // whoever asked need not be who did it
  const { user, detail } = db().prepare("SELECT user, detail FROM audit ORDER BY id DESC LIMIT 1").get() as { user: string | null; detail: string };
  assert.deepEqual([user, JSON.parse(detail).asked], [null, "alice"]);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(told.at(-1), "Holonet: acme/app #12, which alice asked to merge, is merged into main: Tidy");
  assert.ok(!snapshot().pulls.some((p) => p.number === 12), "off the list");
  await settleMerges();
  assert.equal(since().length, 2, "once");
});

test("how a merge nobody said the end of ends", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", answers(14));
  await refreshPulls();
  const ref = { ...pull, number: 14 };
  hurry(1000);
  answer = [504, { error: "it may have been merged" }];
  const open = { state: "OPEN", headRefOid: head };
  let at = Date.now();
  /** Asks for it and looks at it that much later (negative: with GitHub silent from then on); what became of it, and the last thing written down. */
  const after = async (now: object | null, ...waits: number[]) => {
    Object.assign(world, { now, down: now === null });
    const got = await merge(ref);
    assert.ok("checking" in got);
    // as if asked for at `at`, which only goes forward
    db().prepare("UPDATE merges SET at = ?, settle_at = ? WHERE id = ?").run(at, at + 1000, got.checking);
    for (const ms of waits) {
      if (ms < 0) Object.assign(world, { now: null, down: true });
      await settleMerges(at + Math.abs(ms));
    }
    at += Math.max(...waits.map(Math.abs)) + 61_000;
    const { state, error } = mergeState(got.checking)!;
    if (state === "checking") db().exec("DELETE FROM merges");
    return [state, error, log().action];
  };
  assert.deepEqual(await after({ state: "MERGED", headRefOid: "b".repeat(40) }, 0), ["failed", "it was merged at another commit", "merge_failed"]);
  assert.deepEqual(await after({ state: "CLOSED", headRefOid: head }, 0), ["failed", "it was closed without merging", "merge_failed"]);
  assert.deepEqual(await after(open, 2000), ["failed", "it took too long and was not merged", "merge_failed"]);
  assert.equal((await after(null, 2000))[0], "checking", "GitHub silent just after");
  assert.deepEqual(await after(null, 2 * HOUR), ["unknown", "GitHub did not say", "merge_unknown"]);
  // in a queue it is merged when its turn comes, or its checks are done
  const queued = { ...open, isInMergeQueue: true };
  assert.equal((await after(queued, 2 * HOUR, 23 * HOUR))[0], "checking");
  assert.equal((await after({ ...open, autoMergeRequest: {} }, 23 * HOUR))[0], "checking");
  assert.deepEqual(await after(queued, 23 * HOUR, 25 * HOUR), ["unknown", "after a day it was still waiting for its turn on GitHub", "merge_unknown"]);
  assert.equal(told.at(-1), "Holonet: acme/app #14, which alice asked to merge, was still waiting for its turn on GitHub after a day, and is not followed any more");
  assert.equal((await after(queued, 5 * HOUR, -5.5 * HOUR))[0], "checking", "GitHub silent for a moment");
  assert.deepEqual(await after(queued, 5 * HOUR, -6.5 * HOUR), ["unknown", "GitHub did not say", "merge_unknown"]);

  // an older launcher may do it at any time, and calls failed what it does not know
  older = true;
  answer = [502, { error: "gh was killed" }];
  assert.deepEqual(await after(open, 0), ["checking", "gh was killed: the launcher is older than holonet: restart it", "merge_checking"]);
  assert.deepEqual(await after(open, 2000), ["unknown", "gh was killed: the launcher is older than holonet: restart it", "merge_unknown"]);
  answer = [409, { error: "it has conflicts" }];
  await assert.rejects(merge(ref), /it has conflicts/, "what it refuses is not done");
  assert.equal(log().action, "merge_failed");
  older = false;
  answer = [502, { error: "it went wrong before merging" }];
  await assert.rejects(merge(ref), /went wrong/);
  assert.equal(log().action, "merge_failed");
});

test("a launcher nobody listens at has done nothing", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", answers(15));
  await refreshPulls();
  const path = CONFIG.launcherSocket;
  CONFIG.launcherSocket = join(dir, "dead.sock");
  ctx.after(() => (CONFIG.launcherSocket = path));
  writeFileSync(CONFIG.launcherSocket, "");
  const before = log().action;
  await assert.rejects(merge({ ...pull, number: 15 }), (err) => (err as { status: number }).status === 502 && /did not answer/.test((err as Error).message));
  assert.equal(log().action, before, "nor was it asked for");
});

test("one that does not say what it is is not asked for anything", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", answers(16));
  await refreshPulls();
  const soon = CONFIG.launcherSoonMs;
  ctx.after(() => ((CONFIG.launcherSoonMs = soon), (older = false)));
  CONFIG.launcherSoonMs = 50;
  hurry(1000);
  older = null;
  const before = [asked.length, log().action];
  await assert.rejects(merge({ ...pull, number: 16 }), (err) => (err as { status: number }).status === 502 && /did not answer \(timeout\)/.test((err as Error).message));
  assert.deepEqual([asked.length, log().action], before);
  assert.equal(snapshot().pulls.find((p) => p.number === 16)!.merging, undefined);
});

test("after its time it is looked for once a minute", () => {
  const due = pacer();
  const rows = [{ settle_at: 1000_000 }, { settle_at: 2000_000 }, { settle_at: null }];
  const at = (now: number) => due(rows, now).map((r) => r.settle_at);
  assert.deepEqual([at(900_000), at(905_000)], [[1000_000, 2000_000], [1000_000, 2000_000]]);
  assert.deepEqual([at(1001_000), at(1006_000), at(1062_000)], [[1000_000, 2000_000], [2000_000], [1000_000, 2000_000]]);
});

test("a restart in the middle of a merge or a launch leaves it to be looked into", () => {
  const ref = JSON.stringify(pull);
  const id = Number(db().prepare("INSERT INTO merges (at, user, ref, title, url, status, sure) VALUES (?, 'alice', ?, 't', 'u', 'asked', 1)").run(Date.now(), ref).lastInsertRowid);
  const job = Number(db().prepare("INSERT INTO jobs (at, user, kind, subject, facts, status) VALUES (?, 'alice', 'updates', '', '{}', 'starting')").run(Date.now()).lastInsertRowid);
  resumeMerges();
  resumeJobs();
  assert.equal(mergeState(id)!.state, "checking");
  assert.equal(jobs().find((j) => j.id === job)!.status, "checking");
  db().exec("DELETE FROM merges; DELETE FROM jobs");
});

test("a launch nobody said the end of is looked up among the sessions of the launcher", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", async (url: string | URL) =>
    String(url).startsWith("http://grafana.test") ? Response.json({ data: { alerts: [{ labels: { alertname: "Disk", host: "server1" }, annotations: {}, state: "Alerting" }] } }) : Response.json({ status: "success", data: { result: [] } }));
  const host = { id: "server1", role: {}, place: null };
  assert.ok(saveSettings({ ...settings(), grafanaUrl: "http://grafana.test", prometheusUrl: "http://prometheus.test", hosts: [host] }).ok);
  await refreshInfra();
  const task = { kind: "alert", host: "server1" };
  const start = () => launch(who, { task, proof: confirm({ for: "launch", task }), lang: "en" }, site);
  hurry(60_000);
  answer = null;
  const job = await start();
  assert.equal(job.status, "checking");
  assert.equal(log().action, "job_checking");
  await assert.rejects(start(), /already a session/);
  const status = () => jobs().find((j) => j.id === job.id)!.status;
  sessions = null; // an older launcher does not know that question
  await settleJobs();
  assert.equal(status(), "checking");
  sessions = [{ id: "0a0a", job: job.id, at: job.at - 86400_000 }, { id: "0b0b", job: job.id + 1, at: Date.now() }];
  await settleJobs();
  assert.equal(status(), "checking", "neither an older one with its number nor another one");
  sessions.push({ id: "0c0c", job: job.id, at: Date.now() });
  await settleJobs();
  assert.equal(status(), "open");
  assert.equal(log().action, "job_opened");
  assert.equal((db().prepare("SELECT session FROM jobs WHERE id = ?").get(job.id) as { session: string }).session, "0c0c", "so it can be closed from here");

  db().exec("UPDATE jobs SET status = 'closed'");
  sessions = [];
  hurry(1000);
  let at = Date.now();
  const then = async (ms: number) => {
    const { id } = await start();
    at += 61_000 + ms;
    db().prepare("UPDATE jobs SET settle_at = ? WHERE id = ?").run(at - ms - 1000, id);
    await settleJobs(at);
    const { status, error } = jobs().find((j) => j.id === id)!;
    db().exec("UPDATE jobs SET status = 'closed'");
    return [status, error, log().action];
  };
  assert.deepEqual(await then(0), ["failed", "it took too long and no session was opened", "job_failed"]);
  sessions = null;
  assert.deepEqual(await then(0), ["unknown", "the launcher did not answer (timeout)", "job_unknown"], "an older one will never say");
  broken = true;
  assert.equal((await then(0))[0], "checking", "one that cannot be asked may say later");
  assert.deepEqual(await then(2 * HOUR), ["unknown", "the launcher did not answer (timeout)", "job_unknown"]);
  answer = [504, { error: "it may be open" }];
  assert.deepEqual(await then(2 * HOUR), ["unknown", "it may be open", "job_unknown"]);

  // nothing was opened, and it is said at once
  answer = [503, { error: "it waited too long for its turn: nothing was done" }];
  await assert.rejects(start(), /waited too long/);
  assert.deepEqual([jobs()[0].status, log().action], ["failed", "job_failed"]);
  answer = [502, { error: "claude did not open the session" }];
  await assert.rejects(start(), /did not open/);
  older = null;
  const soon = CONFIG.launcherSoonMs;
  CONFIG.launcherSoonMs = 50;
  const count = jobs().length;
  await assert.rejects(start(), (err) => (err as { status: number }).status === 502 && /did not answer/.test((err as Error).message));
  assert.equal(jobs().length, count, "not even written down");
  CONFIG.launcherSoonMs = soon;
  older = true;
  assert.deepEqual(await then(2 * HOUR), ["unknown", "claude did not open the session: the launcher is older than holonet: restart it", "job_unknown"]);
  older = false;
});
