// Merging through the launcher, with a stand-in `gh`: what it refuses, what it
// runs, and which branches it leaves alone.

import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { merge, NotMerged, parseRules, said } from "../launcher/merge.ts";

const dir = mkdtempSync(join(tmpdir(), "holonet-merge-"));
const gh = join(dir, "gh");
const world = join(dir, "world.json");
const log = join(dir, "log.jsonl");
writeFileSync(gh, `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2), w = JSON.parse(fs.readFileSync(${JSON.stringify(world)}, "utf8"));
const save = () => fs.writeFileSync(${JSON.stringify(world)}, JSON.stringify(w));
const fail = (m) => { save(); console.error(m); process.exit(1); };
if (args[1] === "graphql") {
  if (w.dark && w.pr.state === "MERGED") fail("connection reset");
  const given = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === "-f" || args[i - 1] === "-F" ? [[a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]] : [])));
  const asked = given.owner + "/" + given.name + "#" + given.number;
  if (asked !== "acme/app#7" || !w.pr) fail("gh: Could not resolve to a PullRequest: " + asked);
  if (given.query.includes("$branch")) {
    if (given.branch !== w.pr.headRefName) fail("wrong branch: " + given.branch);
    console.log(JSON.stringify({ data: { repository: { pullRequest: { headRef: w.pr.headRef }, pullRequests: { totalCount: w.stacked } } } }));
  } else {
    console.log(JSON.stringify({ data: { repository: { deleteBranchOnMerge: w.auto === true, pullRequest: w.pr } } }));
    if (w.pr?.mergeable === "UNKNOWN") { if (--w.unknown <= 0) w.pr.mergeable = "MERGEABLE"; save(); }
  }
} else {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
  if (args[0] === "pr") {
    if (w.refuse) fail(w.refuse);
    if (w.hang) { process.kill(process.pid, "SIGTERM"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000); }
    if (!w.queue) w.pr.state = "MERGED";
    Object.assign(w.pr, w.after);
    if (w.lost) fail("connection reset");
  } else if (w.keep) fail("gh: Reference cannot be deleted (HTTP 422)");
  save();
}
`);
chmodSync(gh, 0o755);

const head = "a".repeat(40);
const good = { state: "OPEN", isDraft: false, mergeable: "MERGEABLE", headRefOid: head, headRefName: "fix/a b", baseRefName: "main", isCrossRepository: false, headRef: { target: { oid: head } }, statusCheckRollup: { state: "SUCCESS" } };
const rules = parseRules("acme", "acme/app");
const go = (w: { pr?: object | null; [k: string]: unknown } = {}, body: object = {}, over = rules) => {
  writeFileSync(world, JSON.stringify({ stacked: 0, ...w, pr: w.pr === null ? null : { ...good, ...w.pr } }));
  writeFileSync(log, "");
  return merge({ repo: "acme/app", number: 7, head, base: "main", deleteBranch: true, ...body }, over, { path: gh, cwd: dir, env: { PATH: process.env.PATH! }, waitMs: 1 });
};
const ran = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as string[]) : []);
const MERGE = ["pr", "merge", "7", "--repo", "acme/app", "--squash", "--match-head-commit", head];
const DELETE = ["api", "-X", "DELETE", "repos/acme/app/git/refs/heads/fix/a%20b"];

test("a ready one is squashed at that commit and its branch deleted", async () => {
  assert.deepEqual(await go(), { merged: true, branch: "deleted" });
  assert.deepEqual(ran(), [MERGE, DELETE]);
  assert.deepEqual(await go({ pr: { mergeable: "UNKNOWN" }, unknown: 3 }), { merged: true, branch: "deleted" }, "it waits for GitHub to work it out");
});

test("anything else is refused before running anything", async () => {
  const no = async (status: number, w: Parameters<typeof go>[0], body?: object) => {
    await assert.rejects(go(w, body), (err) => err instanceof NotMerged && err.status === status, JSON.stringify([w, body]));
    assert.deepEqual(ran(), []);
  };
  for (const pr of [{ state: "MERGED" }, { headRefOid: "b".repeat(40) }, { isDraft: true }, { baseRefName: "next" }, { statusCheckRollup: null }, { statusCheckRollup: { state: "PENDING" } }, { mergeable: "CONFLICTING" }]) await no(409, { pr });
  await no(409, { pr: { mergeable: "UNKNOWN" }, unknown: 99 });
  await no(409, { auto: true }, { deleteBranch: false });
  await no(409, { pr: { isCrossRepository: true } });
  await assert.rejects(go({ pr: null }), (err) => String((err as { stderr: string }).stderr).includes("Could not resolve"));
  assert.deepEqual(ran(), []);
  await no(403, {}, { repo: "other/app" });
  for (const body of [{ repo: "acme" }, { repo: "acme/app/x" }, { number: "7" }, { number: 0 }, { head: "--admin" }, { deleteBranch: undefined }, { base: undefined }]) await no(400, {}, body);
  await assert.rejects(merge({ repo: "acme/app", number: 7, head, base: "main", deleteBranch: true }, parseRules("", ""), { path: gh, cwd: dir, env: {} }), /not allowed/, "off until told otherwise");
});

test("nothing is merged once nobody is waiting, however far it got", async () => {
  await assert.rejects(go({ pr: { mergeable: "UNKNOWN" }, unknown: 2 }, { deadline: Date.now() + 20 }), (err) => err instanceof NotMerged && err.status === 503);
  assert.deepEqual(ran(), []);
  assert.equal((await go({}, { deadline: Date.now() + 60_000 })).merged, true);
});

test("a branch that somebody still needs stays", async () => {
  assert.equal((await go({}, { deleteBranch: false })).branch, "kept");
  assert.deepEqual(ran(), [MERGE]);
  assert.equal((await go({ stacked: 1 })).branch, "stacked");
  assert.deepEqual(ran(), [MERGE]);
  assert.equal((await go({ after: { headRef: { target: { oid: "c".repeat(40) } } } })).branch, "moved");
  assert.deepEqual(ran(), [MERGE]);
  assert.equal((await go({ after: { headRef: null } })).branch, "deleted", "somebody was faster");
  assert.deepEqual(ran(), [MERGE]);
  assert.equal((await go({ auto: true })).branch, "deleted", "the repository deletes them by itself");
  assert.deepEqual(ran(), [MERGE]);
  assert.equal((await go({ keep: true })).branch, "failed", "merged all the same");
});

test("one from a fork is merged only when told to, and its branch is somebody else's", async () => {
  assert.equal((await go({ pr: { isCrossRepository: true } }, {}, parseRules("acme", "acme/app", "1"))).branch, "fork");
  assert.deepEqual(ran(), [MERGE]);
});

test("the launcher merges only so many an hour, and the ones it refuses do not count", async () => {
  const start = (max: string) => spawn(process.execPath, ["launcher/main.ts"], { stdio: ["ignore", "pipe", "ignore"], env: { PATH: process.env.PATH!, HOME: dir, LAUNCHER_WORKDIR: dir, LAUNCHER_DIR: join(dir, "run"), LAUNCHER_GH: gh, LAUNCHER_MERGE: "acme", LAUNCHER_MAX_MERGES: max } });
  const launcher = start("2");
  try {
    await once(launcher.stdout, "data");
    const ask = (pr: object) => {
      writeFileSync(world, JSON.stringify({ stacked: 0, pr: { ...good, ...pr } }));
      return new Promise<number>((resolve, reject) => request({ socketPath: join(dir, "run/launcher.sock"), path: "/merge", method: "POST" }, (res) => resolve(res.resume().statusCode!)).on("error", reject).end(JSON.stringify({ repo: "acme/app", number: 7, head, base: "main", deleteBranch: false })));
    };
    assert.deepEqual([await ask({ isDraft: true }), await ask({}), await ask({}), await ask({})], [409, 200, 200, 429]);
  } finally {
    launcher.kill();
  }
  assert.equal((await once(start("many"), "exit"))[0], 2, "a limit that is not a number is no limit");
});

test("what GitHub says decides: refused, queued, or merged with the answer lost", async () => {
  const notKnown = (why: RegExp) => (err: unknown) => err instanceof NotMerged && err.status === 504 && why.test(err.message);
  for (const no of ["GraphQL: refusing to allow it without `workflow` scope (mergePullRequest)", "GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)", "GraphQL: Squash merges are not allowed on this repository. (mergePullRequest)", "GraphQL: At least 1 approving review is required by reviewers with write access. (mergePullRequest)", 'GraphQL: Required status check "test" is expected. (mergePullRequest)', "GraphQL: Resource not accessible by personal access token (mergePullRequest)", "HTTP 401: Bad credentials", "X Pull request acme/app#7 is not mergeable: the base branch policy prohibits the merge.", "HTTP 403: Resource not accessible"])
    await assert.rejects(go({ refuse: no }), (err) => !(err instanceof NotMerged) && String((err as { stderr: string }).stderr).includes(no), no);
  // still open, and it may be merged a moment later all the same
  for (const lost of ['Post "https://api.github.com/graphql": EOF', "HTTP 502: Bad Gateway", "HTTP 408: Request Timeout", "GraphQL: Something went wrong while executing your query", "GraphQL: Merge already in progress (mergePullRequest)", "GraphQL: Timeout while executing the mutation", "GraphQL: something nobody here has heard of (mergePullRequest)"]) await assert.rejects(go({ refuse: lost }), notKnown(/may have been merged/), lost);
  await assert.rejects(go({ hang: true }), notKnown(/may have been merged/), "killed in the middle");
  await assert.rejects(go({ queue: true }), notKnown(/queue/));
  assert.deepEqual(ran(), [MERGE]);
  assert.deepEqual(await go({ lost: true }), { merged: true, branch: "deleted" });
  await assert.rejects(go({ lost: true, dark: true }), (err) => err instanceof NotMerged && err.status === 504, "the launcher does not know either");
});

test("a program that says nothing is told by how it ended, never by its command line", async () => {
  const run = promisify(execFile);
  const how = (script: string, timeout = 0) => run(process.execPath, ["-e", script, "--", "a secret prompt"], { timeout }).then(() => "", said);
  assert.equal(await how("setTimeout(() => {}, 9000)", 100), "it was stopped (SIGTERM) and said nothing");
  assert.equal(await how("process.kill(process.pid, 'SIGKILL')"), "it was stopped (SIGKILL) and said nothing");
  assert.equal(await how("process.exit(3)"), "it ended with code 3 and said nothing");
  assert.equal(await how("console.error('  no login\\nmore'); process.exit(1)"), "no login");
  assert.equal(await run(join(dir, "missing"), ["a secret prompt"]).then(() => "", said), "it could not be run (ENOENT)");
  assert.equal(said(new Error("not json")), "not json");
  await assert.rejects(go({ hang: true }), (err) => (err as Error).message === "it may have been merged: it was stopped (SIGTERM) and said nothing");
});

test("the rules are names, nothing else", () => {
  assert.deepEqual(parseRules(" acme, me ", "acme/app, acme/site#a/b"), { owners: ["acme", "me"], deploys: ["acme/app", "acme/site#a/b"], forks: false });
  assert.deepEqual(["", "0", "1"].map((v) => parseRules("acme", "", v).forks), [false, false, true]);
  assert.throws(() => parseRules("acme", "", "yes"));
  assert.throws(() => parseRules("acme", "acme/app#"));
  assert.throws(() => parseRules("acme/app", ""));
  assert.throws(() => parseRules("acme", "app"));
});
