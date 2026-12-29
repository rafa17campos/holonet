// What is left of the plans of the AI tools.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { converse, parseTools, quotas, readAgy, readClaude, readCodex } from "../launcher/quotas.ts";
import { QUOTA_ENTRYPOINT, lowQuotas, quotaLevel, quotaPace } from "../shared/quotas.ts";
import type { Quota } from "../shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "holonet-quotas-"));
process.env.HOLONET_DATA_DIR = dir;
process.env.HOLONET_CLAUDE_DIRS = join(dir, "claude");
process.env.HOLONET_PROC_DIR = "/proc";
const { mergeQuotas, quotaList } = await import("../server/quotas.ts");
const { collectRegistrySessions } = await import("../server/sessions.ts");

const at = Date.parse("2030-05-06T07:00:00Z");

test("Claude: the plan's limits and those of one model", () => {
  const limit = (over: object) => ({ kind: "k", group: "weekly", percent: 40, percent_precise: 39.5, resets_at: "2030-05-06T07:00:00+00:00", scope: null, ...over });
  const out = readClaude({ rate_limits_available: true, rate_limits: { limits: [
    limit({ group: "session", percent: 30, percent_precise: undefined, resets_at: null }), limit({}),
    limit({ percent_precise: 100, scope: { model: { display_name: "Big" } } }), limit({ group: "something new" }),
  ] } });
  assert.deepEqual(out.map((l) => [l.scope, l.hours, Number(l.left.toFixed(3)), l.resetsAt]), [[null, 5, 0.7, null], [null, 168, 0.605, at], ["Big", 168, 0, at]]);
  assert.throws(() => readClaude({ rate_limits_available: false }), /subscription/);
  assert.throws(() => readClaude({ rate_limits_available: true, rate_limits: {} }), /no limits/);
});

test("Codex: both windows of every limit it has", () => {
  const w = (usedPercent: number, windowDurationMins: number) => ({ usedPercent, windowDurationMins, resetsAt: at / 1000 });
  const main = { limitName: null, primary: w(50, 300), secondary: w(25, 10080) };
  const read = (r: object) => readCodex(r).map((l) => [l.scope, l.hours, Number(l.left.toFixed(2)), l.resetsAt]);
  assert.deepEqual(read({ rateLimits: main, rateLimitsByLimitId: null }), [[null, 5, 0.5, at], [null, 168, 0.75, at]]);
  assert.deepEqual(read({ rateLimits: main, rateLimitsByLimitId: { codex: main, other: { limitName: "Spark", primary: w(120, 300), secondary: null } } }).at(-1), ["Spark", 5, 0, at]);
  assert.throws(() => readCodex({ rateLimits: null }), /no limits/);
});

test("Antigravity: a limit without a fraction has nothing left", () => {
  const out = readAgy({ command: { data: { groups: [
    { name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 0.6, reset_time: "2030-05-06T07:00:00Z" }, { window: "5h", reset_time: "2030-05-06T07:00:00Z" }] },
    { name: "Claude and GPT models", buckets: [{ window: "5h", remaining_fraction: 1 }] },
  ] } } });
  assert.deepEqual(out, [
    { scope: "Gemini", hours: 5, left: 0, resetsAt: at },
    { scope: "Gemini", hours: 168, left: 0.6, resetsAt: at },
    { scope: "Claude and GPT", hours: 5, left: 1, resetsAt: null },
  ]);
  assert.throws(() => readAgy({}), /no limits/);
});

test("LAUNCHER_QUOTAS names the tools and, if needed, where they are", () => {
  assert.deepEqual(parseTools(" claude, codex=/opt/a=b ,agy", "/bin/claude"), [{ tool: "claude", cmd: "/bin/claude" }, { tool: "codex", cmd: "/opt/a=b" }, { tool: "agy", cmd: "agy" }]);
  assert.deepEqual(parseTools("", "claude"), []);
  assert.throws(() => parseTools("toString", "claude"), /not one of/);
});

test("asking a program: its answer, a refusal, silence and one that is not there", async () => {
  const opts = { cwd: dir, env: { PATH: process.env.PATH } };
  // says something else first, answers in two pieces, and never closes by itself
  const script = `process.stdin.on("data", () => { process.stdout.write('starting\\n{"id":1}\\n{"id":2,"res'); setTimeout(() => process.stdout.write('ult":7}\\n'), 20); }); setInterval(() => {}, 1000);`;
  const say = (js: string, pick: Parameters<typeof converse>[3], ms?: number) => converse(process.execPath, ["-e", js], [{ hello: 1 }], pick, opts, ms);
  assert.deepEqual(await say(script, (m) => (m.id === 2 ? m : undefined)), { id: 2, result: 7 });
  await assert.rejects(say(script, () => { throw new Error("not logged in"); }), /not logged in/);
  await assert.rejects(say(script, () => undefined, 300), /in time/);
  await assert.rejects(say("process.exit(3)", () => undefined), /without an answer \(3\)/);
  assert.deepEqual(await quotas([{ tool: "agy", cmd: "/nonexistent/agy" }], opts), [{ tool: "agy", error: "/nonexistent/agy not found" }]);
});

test("a tool that fails keeps its last numbers until their window starts again", () => {
  const limits = [{ scope: null, hours: 5, left: 0.05, resetsAt: 2000 }, { scope: null, hours: 168, left: 0.5, resetsAt: 9000 }];
  const good = mergeQuotas([], [{ tool: "codex", limits }], 1000);
  const bad = mergeQuotas(good, [{ tool: "codex", error: "x" }, { tool: "agy", error: "y" }], 1500);
  assert.deepEqual(bad, [{ tool: "codex", limits, at: 1000, error: "x" }, { tool: "agy", limits: [], at: null, error: "y" }]);
  assert.deepEqual(lowQuotas(bad).map((q) => q.limit.hours), [5]);
  const later: Quota[] = quotaList(3000, bad);
  assert.deepEqual(later[0].limits.map((l) => l.hours), [168]);
  assert.deepEqual([1, 0.26, 0.25, 0.11, 0.1, 0].map(quotaLevel), ["", "", "warn", "warn", "crit", "crit"]);
});

test("the even pace goes from all to nothing along the window", () => {
  const limit = { scope: null, hours: 5, left: 0.9, resetsAt: at };
  const h = 3600_000;
  assert.deepEqual([6, 5, 2, 0, -1].map((left) => quotaPace(limit, at - left * h)), [1, 1, 0.4, 0, 0]);
  assert.equal(quotaPace({ ...limit, resetsAt: null }, at), null);
});

test("Claude Code being asked is not a session", () => {
  const sessions = join(dir, "claude", "sessions");
  mkdirSync(sessions, { recursive: true });
  const stat = readFileSync("/proc/self/stat", "utf8");
  const procStart = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  const entry = (id: string, entrypoint: string) => writeFileSync(join(sessions, `${id}.json`), JSON.stringify({ pid: process.pid, procStart, sessionId: id, cwd: "/w/app", entrypoint }));
  entry("real", "cli");
  entry("asked", QUOTA_ENTRYPOINT);
  assert.deepEqual(collectRegistrySessions().map((s) => s.id), ["real"]);
});
