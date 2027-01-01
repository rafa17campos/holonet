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
writeFileSync(join(dir, "github.token"), "x");
const { CONFIG } = await import("../server/config.ts");
const { confirmChallenge } = await import("../server/auth.ts");
const { db } = await import("../server/db.ts");
const { refreshPulls } = await import("../server/github.ts");
const { jobs, launch, resumeJobs, settleJobs } = await import("../server/jobs.ts");
const { mergePull, mergeState, resumeMerges, settleMerges } = await import("../server/merge.ts");
const { saveSettings, settings } = await import("../server/settings.ts");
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
const asked: unknown[] = [];
const launcher = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (req.url === "/sessions") return void res.writeHead(sessions ? 200 : 404).end(JSON.stringify(sessions ? { sessions } : { error: "not found" }));
  const [status, out] = req.method === "GET" ? [200, { owners: ["acme"], deploys: ["acme/app"] }] : (asked.push(JSON.parse(body)), answer ?? []);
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
const actions = () => (db().prepare("SELECT action FROM audit ORDER BY id").all() as { action: string }[]).map((r) => r.action);

test("a merge nobody said the end of is looked up on GitHub, and only then written down", async (ctx) => {
  let now: object = { state: "OPEN", headRefOid: head };
  let down = false;
  ctx.mock.method(globalThis, "fetch", async (_: unknown, o: { body: string }) =>
    !o.body.includes("pullRequest(number: 12)") ? github([node(12)]) : down ? new Response("", { status: 502 }) : Response.json({ data: { repository: { pullRequest: now } } }));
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
  const id = await ask();
  assert.deepEqual(since(), ["merge_unknown"]);
  await settleMerges();
  assert.equal(mergeState(id)!.state, "checking", "still open, and there is time left");
  await assert.rejects(merge(ref), /not known yet/, "not twice");
  down = true;
  await settleMerges();
  assert.equal(mergeState(id)!.state, "checking", "GitHub not answering says nothing");
  down = false;
  now = { state: "MERGED", headRefOid: head };
  await settleMerges();
  assert.deepEqual(mergeState(id), { state: "merged", branch: "unknown", error: null });
  assert.deepEqual(since(), ["merge_unknown", "pull_merged"]);
  assert.ok(!snapshot().pulls.some((p) => p.number === 12), "off the list");
  await settleMerges();
  assert.equal(since().length, 2, "once");
});

test("a merge that did not happen in time has failed, and one nobody can say stays unknown", async (ctx) => {
  let seen = true;
  ctx.mock.method(globalThis, "fetch", async (_: unknown, o: { body: string }) =>
    !o.body.includes("pullRequest(number: 13)") ? github([node(13)]) : Response.json({ data: { repository: seen ? { pullRequest: { state: "OPEN", headRefOid: head } } : null } }));
  await refreshPulls();
  const ref = { ...pull, number: 13 };
  hurry(0);
  // the launcher itself can say so too
  answer = [504, { error: "it may have been merged" }];
  const one = await merge(ref);
  assert.ok("checking" in one);
  await new Promise((r) => setTimeout(r, 5));
  await settleMerges();
  assert.equal(mergeState(one.checking)!.state, "failed");
  assert.equal(log().action, "merge_failed");
  seen = false;
  const two = await merge(ref);
  assert.ok("checking" in two);
  db().prepare("UPDATE merges SET settle_at = settle_at - 7200000 WHERE id = ?").run(two.checking);
  await settleMerges();
  assert.equal(mergeState(two.checking)!.state, "unknown");
  assert.equal(log().action, "merge_unknown");
  assert.equal(mergeState(999), null);
});

test("a restart in the middle of a merge or a launch leaves it to be looked into", () => {
  const ref = JSON.stringify(pull);
  const id = Number(db().prepare("INSERT INTO merges (at, user, ref, title, url, status) VALUES (?, 'alice', ?, 't', 'u', 'asked')").run(Date.now(), ref).lastInsertRowid);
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
  hurry(0);
  const two = await start();
  await new Promise((r) => setTimeout(r, 5));
  await settleJobs();
  assert.equal(jobs().find((j) => j.id === two.id)!.status, "failed");
});
