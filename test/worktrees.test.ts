// Forgotten worktrees and open pull requests.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { OpenPull, Session } from "../shared/types.ts";
import { parseList, slugOf, worktrees, type FoundWorktree } from "../launcher/worktrees.ts";

process.env.HOLONET_DATA_DIR = mkdtempSync(join(tmpdir(), "holonet-wt-"));
const { readPulls } = await import("../server/github.ts");
const { canMerge, deploysFrom, waitingPulls } = await import("../shared/pulls.ts");
const { isSpare, refreshWorktrees, worksIn, worktreeList } = await import("../server/worktrees.ts");
const { CONFIG } = await import("../server/config.ts");

test("worktrees: what is only there, what it frees and who is left out", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "holonet-repos-")));
  const git = (dir: string, ...args: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=a", "-c", "user.email=a@example.org", ...args], { stdio: "pipe" }).toString().trim();
  const app = join(root, "my app");
  mkdirSync(app);
  mkdirSync(join(root, "not-a-repo"));
  git(app, "init", "-q", "-b", "main");
  git(app, "commit", "-q", "--allow-empty", "-m", "one");
  git(app, "remote", "add", "origin", "git@github.com:acme/my-app.git");
  git(app, "worktree", "add", "-q", "-b", "feat/x", join(root, "x"));
  git(app, "worktree", "add", "-q", "--detach", join(root, "y"));
  git(app, "worktree", "lock", join(root, "y"));
  git(join(root, "x"), "commit", "-q", "--allow-empty", "-m", "two");
  writeFileSync(join(root, "x", "new file"), Buffer.alloc(3 * 1024 * 1024, 1));
  writeFileSync(join(root, "cache"), Buffer.alloc(8 * 1024 * 1024, 1));
  linkSync(join(root, "cache"), join(root, "x", "linked"));

  const [x, y, ...more] = await worktrees([root, "/nonexistent"]);
  assert.equal(more.length, 0);
  assert.deepEqual([x.repo, x.slug, x.path, x.branch, x.dirty, x.own, x.locked, x.mb], ["my app", "acme/my-app", join(root, "x"), "feat/x", 2, 1, false, 3]);
  assert.ok(Math.abs(x.usedAt! - Date.now()) < 60_000);
  assert.deepEqual([y.branch, y.dirty, y.own, y.locked, y.mb], [null, 0, 0, true, 0]);
  assert.deepEqual((await worktrees([app])).length, 2, "a repository itself");
  assert.deepEqual(parseList(""), []);
  assert.deepEqual(["https://github.com/a/b.c.git", "https://github.com/a/b/", "https://example.org/a/b"].map(slugOf), ["a/b.c", "a/b", null]);
});

test("a worktree can go only when nothing would be lost with it", () => {
  const now = 1000 * 86400_000;
  const old = now - 4 * 86400_000;
  const found = (over: Partial<FoundWorktree> = {}): FoundWorktree => ({ repo: "app", slug: "acme/app", path: "/w/x", branch: "x", head: "abc", mb: 1, usedAt: old, dirty: 0, own: 0, locked: false, ...over });
  const pr = (state: "open" | "merged" | "closed", head = "abc") => ({ number: 1, url: "https://github.com/acme/app/pull/1", state, head });
  const spare = (f: FoundWorktree, p: ReturnType<typeof pr> | null = null, usedAt: number | null = old, live = false) => isSpare({ found: f, pr: p }, usedAt, live, now);
  assert.ok(spare(found()));
  assert.ok(spare(found(), pr("closed")));
  assert.ok(!spare(found(), null, old, true), "somebody is in it");
  assert.ok(!spare(found(), null, now - 3600_000), "just used");
  assert.ok(!spare(found({ dirty: 1 })));
  assert.ok(!spare(found({ locked: true })));
  assert.ok(!spare(found(), pr("open")));
  assert.ok(!spare(found({ own: 2 })));
  assert.ok(spare(found({ own: 2 }), pr("merged")), "squashed: the commits are in the pull request");
  assert.ok(!spare(found({ own: 2 }), pr("merged", "older")), "commits made after the merge");
  assert.ok(!spare(found({ own: 2 }), pr("closed")));
  assert.ok(!isSpare({ found: found(), pr: undefined }, old, false, now), "nobody has said whether it has a pull request");
});

test("a pull request nobody has said anything about is not the same as none", async (t) => {
  const box = mkdtempSync(join(tmpdir(), "holonet-wtl-"));
  const path = join(box, "l.sock");
  const names = Array.from({ length: 65 }, (_, i) => `b${i}`);
  const old = Date.now() - 9 * 86400_000;
  const at = (branch: string, over: object = {}) => ({ repo: "app", slug: "acme/app", path: `/w/${branch}`, branch, head: "abc", mb: 1, usedAt: old, dirty: 0, own: 0, locked: false, ...over });
  const found = [at("done", { own: 2 }), ...names.map((n) => at(n)), at("hidden", { slug: "acme/hidden" }), at("elsewhere", { slug: null })];
  const launcher = createServer((_, res) => res.end(JSON.stringify({ worktrees: found }))).listen(path);
  const real = { ...CONFIG };
  const realFetch = globalThis.fetch;
  t.after(() => {
    launcher.close();
    Object.assign(CONFIG, real);
    globalThis.fetch = realFetch;
  });
  await once(launcher, "listening");
  writeFileSync(join(box, "token"), "t");
  Object.assign(CONFIG, { launcherSocket: path, githubTokenFile: "" });
  const told = (branch: string, now = Date.now()) => {
    const row = worktreeList([], now).find((w) => w.path === `/w/${branch}`)!;
    return [row.pr?.number ?? null, row.prUnknown ?? false, row.spare];
  };

  await refreshWorktrees();
  assert.deepEqual([told("b0"), told("elsewhere")], [[null, true, false], [null, false, true]], "without a token");

  CONFIG.githubTokenFile = join(box, "token");
  let down: boolean | "second" = true;
  globalThis.fetch = (async (_: string, init: { body: string }) => {
    if (down === true || (down && init.body.includes('\\"b64\\"'))) return new Response("", { status: 502 });
    const data: Record<string, unknown> = {};
    for (const [, alias, name, branch] of JSON.parse(init.body).query.matchAll(/(b\d+): repository\(owner: "acme", name: "(\w+)"\) \{ pullRequests\(headRefName: "(\w+)"/g)) {
      data[alias] = name === "hidden" ? null : { pullRequests: { nodes: branch === "done" ? [{ number: 8, url: "https://github.com/acme/app/pull/8", state: "MERGED", headRefOid: "abc" }] : branch === "b64" ? [{ number: 7, url: "https://github.com/acme/app/pull/7", state: "OPEN", headRefOid: "abc" }] : [] } };
    }
    return Response.json({ data });
  }) as typeof fetch;
  t.mock.method(console, "error", () => undefined);
  await refreshWorktrees();
  assert.deepEqual(told("b0"), [null, true, false], "GitHub down since the start");

  down = false;
  await refreshWorktrees();
  assert.deepEqual([told("b0"), told("b64"), told("hidden")], [[null, false, true], [7, false, false], [null, true, false]], "all of them are asked about, however many");

  down = true;
  await refreshWorktrees();
  assert.deepEqual([told("b0"), told("b64")], [[null, false, true], [7, false, false]], "what it said last is kept");

  // not for ever: a pull request may have been opened since
  const now = Date.now();
  const MIN = 60_000;
  await refreshWorktrees(now + 30 * MIN);
  assert.deepEqual(told("b0", now + 30 * MIN), [null, false, true]);
  await refreshWorktrees(now + 40 * MIN);
  assert.deepEqual([told("b0", now + 40 * MIN), told("elsewhere", now + 40 * MIN)], [[null, true, false], [null, false, true]]);

  down = "second";
  await refreshWorktrees(now + 50 * MIN);
  assert.deepEqual([told("b0", now + 50 * MIN), told("b64", now + 50 * MIN)], [[null, false, true], [null, true, false]], "a batch that fails does not take the others with it");

  // the launcher stopped: they are still there, and after a while nobody knows how
  CONFIG.launcherSocket = join(box, "stopped.sock");
  await refreshWorktrees(now + 60 * MIN);
  assert.deepEqual(told("elsewhere", now + 60 * MIN), [null, false, true]);
  assert.deepEqual(told("elsewhere", now + 90 * MIN), [null, false, false]);
  assert.deepEqual([told("done", now + 90 * MIN), worktreeList([], now + 90 * MIN).find((w) => w.path === "/w/done")!.own], [[8, false, false], 0], "what GitHub had said by then still holds");
  CONFIG.launcherSocket = path;

  CONFIG.githubTokenFile = "";
  await refreshWorktrees(now + 61 * MIN);
  assert.deepEqual(told("b0", now + 61 * MIN), [null, true, false], "without a token, at once");
  CONFIG.launcherSocket = "";
  await refreshWorktrees();
  assert.deepEqual(worktreeList([]), []);
});

test("a session works in a worktree by its folder or because it was told to", () => {
  const s = (mission: string | null) => ({ mission, lastPrompt: null });
  assert.ok(worksIn("/w/app", s(null), "/w/app/web"));
  assert.ok(!worksIn("/w/app", s(null), "/w/app-v2"));
  assert.ok(worksIn("/w/app", s("You are working in /w/app (branch x)"), "/w"));
  assert.ok(!worksIn("/w/app", s("look at /w/app-v2"), "/w"));
  assert.ok(!worksIn("/w/a.p", s("look at /w/app"), null));
});

test("readPulls: every repository together, the newest first", () => {
  const node = (number: number, updatedAt: string, over = {}) => ({ number, title: `t${number}`, url: `https://github.com/acme/app/pull/${number}`, state: "OPEN", updatedAt, author: { login: "alice", __typename: "User" }, mergeable: "MERGEABLE", headRefOid: `c${number}`, baseRefName: "main", ...over });
  const checks = (state: string) => ({ statusCheckRollup: { state } });
  const list = readPulls({ viewer: { repositories: { nodes: [
    { nameWithOwner: "acme/app", pullRequests: { nodes: [node(1, "2026-01-01T00:00:00Z", { ...checks("FAILURE"), mergeable: "CONFLICTING" })] } },
    { nameWithOwner: "acme/web", pullRequests: { nodes: [node(2, "2026-01-02T00:00:00Z", { isDraft: true, author: null, isCrossRepository: true })] } },
  ] } } });
  assert.deepEqual(list.map((p) => [p.repo, p.number, p.checks, p.draft, p.conflict, p.author, p.head]), [["acme/web", 2, null, true, false, null, "c2"], ["acme/app", 1, "fail", false, true, "alice", "c1"]]);
  assert.deepEqual(list.map((p) => p.fork), [true, false]);
});

test("waitingPulls: only what nobody else is going to move", () => {
  const pull = (number: number, over: Partial<OpenPull> = {}): OpenPull => ({ repo: "acme/app", number, title: "t", url: `u${number}`, draft: false, author: "alice", fork: false, updatedAt: 0, checks: "ok", conflict: false, head: "a", base: "main", autoDelete: false, merge: "merges", ...over });
  const pulls = [pull(1), pull(2, { checks: "fail" }), pull(3, { conflict: true }), pull(4, { draft: true }), pull(5, { checks: "pending" }), pull(6, { checks: null }), pull(7, { draft: true, checks: "fail" }), pull(8, { checks: "fail" }), pull(9)];
  const at = (number: number, state: string) => ({ state, pr: { number, repo: "acme/app", url: `u${number}` } }) as Session;
  assert.deepEqual(waitingPulls({ pulls, sessions: [at(8, "busy"), at(9, "busy")] }).map((p) => p.number), [1, 2, 3]);
  assert.deepEqual(waitingPulls({ pulls, sessions: [at(8, "idle"), at(9, "idle")] }).map((p) => p.number), [1, 2, 3, 8, 9]);
  assert.deepEqual([...pulls, pull(10, { merge: null })].filter((p) => canMerge(p, { sessions: [at(9, "busy")] })).map((p) => p.number), [1], "green, whole, nobody on it, and allowed");
});

test("only a merge into the branch that deploys is said to deploy", () => {
  const at = (repo: string, base: string) => deploysFrom(["Acme/app", "acme/site#release"], { repo, base });
  assert.deepEqual([at("acme/app", "main"), at("acme/app", "feature"), at("acme/site", "release"), at("acme/site", "main"), at("acme/other", "main")], [true, false, true, false, false]);
});
