// What is left of the plans of the AI tools.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { converse, parseTools, quotas, readAgy, readClaude, readCodex } from "../launcher/quotas.ts";
import { QUOTA_ENTRYPOINT, fuelOf, lowQuotas, nextJob, quotaLevel, quotaPace, refilled } from "../shared/quotas.ts";
import { applyPatch } from "../shared/patch.ts";
import type { HoloState, Quota } from "../shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "holonet-quotas-"));
process.env.HOLONET_DATA_DIR = dir;
process.env.HOLONET_CLAUDE_DIRS = join(dir, "claude");
process.env.HOLONET_PROC_DIR = "/proc";
process.env.HOLONET_LAUNCHER_SOCKET = join(dir, "run/launcher.sock");
const { makePatch } = await import("../server/patch.ts");
const { refreshLauncher, refreshPlans, snapshot } = await import("../server/state.ts");
Object.assign(globalThis, { localStorage: { getItem: () => "en", setItem: () => undefined } });
const { fuelTexts, fuelTitle, quotaPaceText, refills, tankText } = await import("../web/src/quotas.ts");
const { mergeQuotas, quotaList, silentTools } = await import("../server/quotas.ts");
const { collectRegistrySessions } = await import("../server/sessions.ts");

const at = Date.parse("2030-05-06T07:00:00Z");

test("Claude: the plan's limits and those of one model", () => {
  const limit = (over: object) => ({ kind: "k", group: "weekly", percent: 40, percent_precise: 39.5, resets_at: "2030-05-06T07:00:00+00:00", scope: null, ...over });
  const out = readClaude({ rate_limits_available: true, rate_limits: { limits: [
    limit({ group: "session", percent: 30, percent_precise: undefined, resets_at: null }), limit({}),
    limit({ percent_precise: 100, scope: { model: { display_name: "Big" } } }), limit({ group: "something new" }),
    limit({ scope: { model: null, surface: { display_name: "Chat" } } }), limit({ scope: { model: null, surface: null, team: "x" } }),
  ] } });
  assert.deepEqual(out.map((l) => [l.scope, l.hours, Number(l.left!.toFixed(3)), l.resetsAt]), [[null, 5, 0.7, null], [null, 168, 0.605, at], ["Big", 168, 0, at], ["Chat", 168, 0.605, at]]);
  assert.throws(() => readClaude({ rate_limits_available: false }), /subscription/);
  assert.throws(() => readClaude({ rate_limits_available: true, rate_limits: {} }), /no limits/);
});

test("Codex: both windows of every limit it has", () => {
  const w = (usedPercent: number, windowDurationMins: number) => ({ usedPercent, windowDurationMins, resetsAt: at / 1000 });
  const main = { limitName: null, primary: w(50, 300), secondary: w(25, 10080) };
  const read = (r: object) => readCodex(r).map((l) => [l.scope, l.hours, Number(l.left!.toFixed(2)), l.resetsAt]);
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
  const renamed = (b: object) => ({ command: { data: { groups: [{ name: "Gemini Models", buckets: [{ window: "5h", ...b }] }] } } });
  assert.throws(() => readAgy(renamed({ remainingFraction: 0.9 })), /does not say/, "a new name is not an empty quota");
  assert.throws(() => readAgy(renamed({ remaining_fraction: "0.9" })), /does not say/);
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
  await assert.rejects(say('console.error("\\nplease log in\\nmore"); process.exit(1)', () => undefined), /^Error: please log in$/);
  assert.deepEqual(await say(`process.stdout.write('null\\n{"id":2}')`, (m) => (m.id === 2 ? m : undefined)), { id: 2 }, "a last line without its end");
  assert.deepEqual(await quotas([{ tool: "agy", cmd: "/nonexistent/agy" }], opts), [{ tool: "agy", error: "agy not found" }]);
});

test("a program that does not want to go after answering is made to", async () => {
  const js = `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); console.log(JSON.stringify({ pid: process.pid }));`;
  const { pid } = await converse(process.execPath, ["-e", js], [], (m) => m, { cwd: dir, env: {} });
  const alive = () => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  assert.ok(alive());
  for (let i = 0; alive() && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(!alive());
});

test("a tool that fails keeps its last numbers until their window starts again", () => {
  const limits = [{ scope: null, hours: 5, left: 0.05, resetsAt: 2000 }, { scope: null, hours: 168, left: 0.5, resetsAt: 9000 }];
  const good = mergeQuotas([], [{ tool: "codex", limits }], 1000);
  const bad = mergeQuotas(good, [{ tool: "codex", error: "x" }, { tool: "agy", error: "y" }], 1500);
  assert.deepEqual(bad, [{ tool: "codex", limits, at: 1000, error: "x" }, { tool: "agy", limits: [], at: null, error: "y" }]);
  assert.deepEqual(lowQuotas(bad).map((q) => q.limit.hours), [5]);
  const later: Quota[] = quotaList(3000, bad);
  assert.deepEqual(later[0].limits.map((l) => [l.hours, l.left, l.resetsAt]), [[5, null, null], [168, 0.5, 9000]], "started again: not known until it is read");
  assert.deepEqual(lowQuotas(later), []);
  assert.deepEqual(silentTools(bad, 1500 + 60_000), ["agy: y"], "for the other it may be a moment");
  assert.deepEqual(silentTools(bad, 20 * 60_000), ["codex: x", "agy: y"]);
  assert.deepEqual([1, 0.26, 0.25, 0.11, 0.1, 0, null].map(quotaLevel), ["", "", "warn", "warn", "crit", "crit", ""]);
});

test("the even pace goes from all to nothing along the window", () => {
  const limit = { scope: null, hours: 5, left: 0.9, resetsAt: at };
  const h = 3600_000;
  assert.deepEqual([6, 5, 2, 0, -1].map((left) => quotaPace(limit, at - left * h)), [1, 1, 0.4, 0, 0]);
  assert.equal(quotaPace({ ...limit, resetsAt: null }, at), null);
});

test("the words for the pace say how far from it what is spent is", () => {
  // half the window to go: an even pace has spent 50 %
  const say = (left: number | null, resetsAt: number | null = at) => quotaPaceText({ scope: null, hours: 5, left, resetsAt }, at - 2.5 * 3600_000);
  assert.deepEqual([0.3, 0.47, 0.48, 0.5, 0.52, 0.53, 0.9].map((left) => say(left)), [
    "20 points over an even pace", "3 points over an even pace", "on an even pace", "on an even pace", "on an even pace", "3 points under an even pace", "40 points under an even pace",
  ]);
  assert.equal(say(0.5, null), "");
  assert.equal(say(null), "", "started again: not known until it is read");
});

test("the tanks have what the 5 hours let a tool spend and the store what the week does, by group when they share no limit", () => {
  const l = (scope: string | null, hours: number, left: number | null) => ({ scope, hours, left, resetsAt: null });
  const fuel = (...limits: ReturnType<typeof l>[]) => (["tanks", "store"] as const).map((place) => fuelOf({ tool: "claude", limits, at: 1, error: null }, place).map((f) => f.left));
  assert.deepEqual(fuel(l(null, 5, 0.9), l(null, 168, 0.3)), [[0.9], [0.3]]);
  assert.deepEqual(fuel(l(null, 5, 0.7), l(null, 168, 0.6), l("One", 168, 0)), [[0.7], [0.6]], "one model is out, the rest go on");
  assert.deepEqual(fuel(l(null, 5, 0.7), l("One", 168, 0)), [[0.7], []], "nor is its week the week of the tool");
  assert.deepEqual(fuel(l(null, 48, 0.7), l(null, 49, 0.6)), [[0.7], [0.6]], "two days are still for the tanks");
  assert.deepEqual(fuel(l("One", 5, 0), l("One", 168, 0.8), l("Two", 5, 0.7), l("Two", 168, 0.6)), [[0, 0.7], [0.8, 0.6]], "groups with nothing in common");
  assert.deepEqual(fuel(l(null, 168, 0.4), l(null, 720, 0.2)), [[], [0.2]], "nothing by the hour; the tightest of the long ones");
  assert.deepEqual(fuel(l(null, 5, null)), [[1], []], "started again since it was read");
  assert.deepEqual(fuel(), [[], []]);
});

test("the words for the fuel name the window each level is of", () => {
  const l = (scope: string | null, hours: number, left: number) => ({ scope, hours, left, resetsAt: null });
  const q = (tool: Quota["tool"], limits: ReturnType<typeof l>[], error: string | null = null): Quota => ({ tool, limits, at: 1, error });
  const texts = (...quotas: Quota[]) => fuelTexts({ quotas } as HoloState).map((f) => [f.text, f.bad]);
  assert.deepEqual(texts(q("claude", [l(null, 5, 0.9), l(null, 168, 0.05)])), [["Claude: 90% (5 h), 5% (week) left", true]]);
  assert.deepEqual(texts(q("agy", [l("One", 5, 1), l("One", 168, 0.5), l("Two", 168, 0.8)])), [["Antigravity · One: 100% (5 h), 50% (week) left", false], ["Antigravity · Two: 80% (week) left", false]]);
  assert.deepEqual(texts(q("codex", [l(null, 720, 0.4), l(null, 168, 0.7)])), [["Codex: 40% (30 d) left", false]], "the tightest one, by its name");
  assert.deepEqual(texts(q("codex", [], "no")), [["Codex: not answering", true]]);

  const week = q("claude", [l(null, 5, 0.9), l(null, 168, 0.5)]);
  assert.deepEqual([fuelTitle([week], "tanks"), fuelTitle([week], "store")], ["TANKS · 5 h", "STORE · week"]);
  assert.equal(fuelTitle([week, q("codex", [l(null, 720, 0.4)])], "store"), "STORE", "a week and a month");
  assert.equal(fuelTitle([q("codex", [l(null, 168, 0.4)])], "tanks"), "TANKS", "nobody has one");
});

test("a tanker goes to what was filled, the tanks or the store", () => {
  const q = (tool: Quota["tool"], five: number, week: number, error: string | null = null): Quota => ({ tool, at: 1, error, limits: [{ scope: null, hours: 5, left: five, resetsAt: null }, { scope: null, hours: 168, left: week, resetsAt: null }] });
  const known = new Map();
  const next = (...list: Quota[]) => refills(known, list).map((f) => [f.tool, f.place, f.from[0].left]);
  assert.deepEqual(next(q("claude", 0.1, 0.2), q("codex", 0.3, 0.4)), [], "the first reading");
  assert.deepEqual(next(q("claude", 1, 0.2), q("codex", 0.3, 1)), [["claude", "tanks", 0.1], ["codex", "store", 0.4]]);
  assert.deepEqual(next(q("claude", 1, 0.2), q("codex", 0.3, 1)), [], "once");
  assert.deepEqual(next(q("claude", 0.5, 0.1)), []);
  assert.deepEqual(next(q("claude", 1, 1, "no")), [], "old numbers fill nothing");
  assert.deepEqual(next(q("claude", 1, 1)), [["claude", "tanks", 0.5], ["claude", "store", 0.1]], "both, from what they had when it last answered");
  next(q("claude", 0.1, 0.1), q("codex", 0.1, 0.1));
  assert.deepEqual(next(q("claude", 1, 1), q("codex", 1, 1)).map(([tool, place]) => `${place} ${tool}`), ["tanks claude", "tanks codex", "store claude", "store codex"], "from left to right");
});

test("a tank is filled when a level goes up for real, whatever the order they come in", () => {
  const f = (...levels: [string | null, number][]) => levels.map(([scope, left]) => ({ scope, left, hours: 5 }));
  assert.equal(refilled([], f([null, 1])), false, "the first reading");
  assert.equal(refilled(f([null, 0.2]), f([null, 1])), true);
  assert.equal(refilled(f([null, 0.9]), f([null, 0.2])), false, "spent");
  assert.deepEqual([0.54, 0.56].map((left) => refilled(f([null, 0.5]), f([null, left]))), [false, true]);
  assert.equal(refilled(f(["One", 0.5], ["Two", 0.1]), f(["One", 0.4], ["Two", 1])), true, "only the second one");
  assert.equal(refilled(f(["One", 0.4], ["Two", 0.9]), f(["Two", 0.9], ["One", 0.4])), false, "the same, the other way round");
  assert.equal(refilled(f(["One", 0.4]), f(["One", 0.4], ["Two", 1])), false, "a new group was not filled");
});

test("the figure under a tank fits: one, two apart, or the lowest of many", () => {
  assert.deepEqual([[], [0.881], [1, 1], [0.45, 0.9], [0.5, 0.2, 0.9]].map(tankText), ["–", "88%", "100%", "45·90", "20%"]);
});

test("the next job goes to whoever would waste the most, and has room now", () => {
  const now = Date.UTC(2030, 0, 1);
  const h = 3600_000;
  const q = (tool: Quota["tool"], five: number, week: number, resets: number | null, over: Partial<Quota> = {}): Quota => ({
    tool, at: now, error: null, ...over,
    limits: [{ scope: null, hours: 5, left: five, resetsAt: now + h }, { scope: null, hours: 168, left: week, resetsAt: resets === null ? null : now + resets * h }],
  });
  const pick = (...list: Quota[]) => {
    const best = nextJob(list, now);
    return best && [best.quota.tool, best.limit.hours, best.limit.left];
  };
  // half the week to go: codex is behind an even pace, claude is ahead of it
  assert.deepEqual(pick(q("claude", 1, 0.4, 84), q("codex", 1, 0.7, 84)), ["codex", 168, 0.7]);
  // less left, but about to be lost
  assert.deepEqual(pick(q("claude", 1, 0.5, 12), q("codex", 1, 0.9, 160)), ["claude", 168, 0.5]);
  assert.deepEqual(pick(q("claude", 0.1, 0.5, 12), q("codex", 1, 0.9, 160)), ["codex", 168, 0.9], "no room in its 5 hours");
  assert.deepEqual(pick(q("claude", 1, 1, null), q("codex", 1, 0.7, 84)), ["codex", 168, 0.7], "what has not started counting can wait");
  assert.deepEqual(pick(q("claude", 1, 0.5, 12, { error: "no" }), q("codex", 1, 0.9, 160), q("agy", 1, 0.4, 84)), ["codex", 168, 0.9], "old numbers do not count");
  assert.equal(pick(q("claude", 1, 0.9, 12)), null, "nobody to compare with");
  assert.equal(pick(q("claude", 1, 0.9, 12), q("codex", 1, 1, 84, { error: "no" })), null);
  assert.equal(pick(q("claude", 1, 0.2, 84), q("codex", 0.1, 1, 84)), null, "nobody has room");
  assert.equal(pick(q("claude", 0.25, 1, 84), q("codex", 1, 0.25, 84)), null, "a quarter is not room");
  assert.deepEqual(pick(q("claude", 1, 0.3, 84), q("codex", 1, 0.2, 84)), ["claude", 168, 0.3], "just over is");
  assert.deepEqual(pick(q("claude", 0.6, 1, null), q("codex", 1, 1, null)), ["codex", 168, 1], "same pace: the one with more now");
  // limits by group of models
  const week = (scope: string | null, left: number | null, resets: number | null) => ({ scope, hours: 168, left, resetsAt: resets === null ? null : now + resets * h });
  const claude = q("claude", 1, 0.2, 84);
  assert.deepEqual(pick({ ...claude, limits: [...claude.limits, week("Big", 0.9, 84)] }, q("codex", 1, 0.5, 84)), ["codex", 168, 0.5], "a model cannot outlive the plan");
  assert.deepEqual(pick({ ...claude, limits: [week("A", 0.9, 84), week("A", 0.4, 84)] }, q("codex", 1, 0.6, 84)), ["codex", 168, 0.6], "its tightest one counts");
  // hours to spare, not percent: 0.8 of 5 hours is less than 0.3 of a week
  assert.deepEqual(pick({ ...claude, limits: [{ scope: null, hours: 5, left: 0.9, resetsAt: now + h / 2 }] }, q("codex", 1, 0.8, 84)), ["codex", 168, 0.8]);
  // started again since it was read, or about to be read: nothing to lose, but better than one going too fast
  assert.deepEqual(pick({ ...claude, limits: [week(null, null, null)] }, q("codex", 1, 0.4, 84)), ["claude", 168, null]);
  assert.deepEqual(pick(q("claude", 1, 0.5, -1), q("codex", 1, 0.7, 84)), ["codex", 168, 0.7]);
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

// --- the launcher, asking stand-ins -----------------------------------------------------

/** Each one notes down how it was run and what it was told, and answers as the real one does. */
const bin = join(dir, "bin");
mkdirSync(bin);
for (const tool of ["claude", "codex", "agy"]) {
  writeFileSync(join(bin, tool), `#!${process.execPath}
const fs = require("node:fs"), dir = ${JSON.stringify(dir)}, tool = ${JSON.stringify(tool)};
fs.appendFileSync(dir + "/runs", tool + "\\n");
fs.writeFileSync(dir + "/" + tool + ".json", JSON.stringify({ args: process.argv.slice(2), env: process.env, cwd: process.cwd() }));
const say = (o) => console.log(JSON.stringify(o)), resets = "2030-05-06T07:00:00Z";
const logout = fs.existsSync(dir + "/logged-out");
if (tool === "agy") say(logout ? { status: "ERROR", error: "please log in" } : { status: "SUCCESS", command: { data: { groups: [{ name: "Gemini Models", buckets: [{ window: "5h", remaining_fraction: 0.6, reset_time: resets }] }] } } });
else require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.request?.subtype === "get_usage") say({ type: "control_response", response: logout ? { subtype: "error", request_id: m.request_id, error: "please log in" } : { subtype: "success", request_id: m.request_id, response: { rate_limits_available: true, rate_limits: { limits: [{ group: "session", percent: 95, resets_at: resets }] } } } });
  if (m.method === "initialize") say({ id: m.id, result: {} });
  if (m.method === "account/rateLimits/read") say(logout ? { id: m.id, error: { message: "please log in" } } : { id: m.id, result: { rateLimits: { primary: { usedPercent: 50, windowDurationMins: 300, resetsAt: Date.parse(resets) / 1000 } } } });
});
`);
  chmodSync(join(bin, tool), 0o755);
}
const socket = process.env.HOLONET_LAUNCHER_SOCKET!;
const launcher = spawn(process.execPath, ["launcher/main.ts"], { stdio: "ignore", env: { PATH: process.env.PATH, HOME: dir, SECRET: "no", LAUNCHER_WORKDIR: dir, LAUNCHER_DIR: join(dir, "run"), LAUNCHER_CLAUDE: join(bin, "claude"), LAUNCHER_QUOTAS: `claude,codex=${join(bin, "codex")},agy=${join(bin, "agy")}` } });
after(() => launcher.kill());
before(async () => {
  for (let i = 0; !existsSync(socket) && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
});

test("from the programs to an open page", async () => {
  const before = snapshot();
  await Promise.all([refreshPlans(), refreshPlans()]);
  assert.deepEqual(readFileSync(join(dir, "runs"), "utf8").trim().split("\n").sort(), ["agy", "claude", "codex"], "asked once, however many want to know");
  const page = applyPatch(before, makePatch(before, snapshot()));
  assert.deepEqual(page.quotas.map((q) => [q.tool, q.error, ...q.limits.map((l) => Number(l.left!.toFixed(2)))]), [["claude", null, 0.05], ["codex", null, 0.5], ["agy", null, 0.6]]);
  assert.equal(page.sources.quotas.ok, true);
  await refreshLauncher();
  assert.equal(snapshot().sources.launcher.ok, true);

  const run = (tool: string) => JSON.parse(readFileSync(join(dir, `${tool}.json`), "utf8"));
  const claude = run("claude");
  for (const flag of ["--safe-mode", "--no-session-persistence"]) assert.ok(claude.args.includes(flag), flag);
  assert.equal(claude.args[claude.args.indexOf("--setting-sources") + 1], "");
  assert.equal(claude.env.CLAUDE_CODE_ENTRYPOINT, QUOTA_ENTRYPOINT);
  for (const tool of ["claude", "codex", "agy"]) assert.deepEqual([run(tool).env.SECRET, run(tool).cwd.endsWith("/run")], [undefined, true]);

  writeFileSync(join(dir, "logged-out"), "");
  await refreshPlans();
  assert.deepEqual(snapshot().quotas.map((q) => [q.error, q.limits.length]), Array(3).fill(["please log in", 1]), "the last numbers stay");
  rmSync(join(dir, "logged-out"));
});

test("a launcher that does not know, and none at all", async (t) => {
  launcher.kill();
  await new Promise((r) => launcher.once("exit", r));
  const old = createServer((_, res) => res.writeHead(404).end('{"error":"not found"}'));
  await new Promise<void>((r) => old.listen(socket, r));
  t.after(() => old.close());
  const told = async () => {
    await refreshLauncher();
    const { ok, off, error } = snapshot().sources.launcher;
    return [ok, off ?? false, error];
  };
  assert.deepEqual(await told(), [false, false, "the launcher is older than holonet: restart it"]);
  await refreshPlans();
  const { ok, off, error } = snapshot().sources.quotas;
  assert.deepEqual([ok, off, error], [true, undefined, null], "told once, by the launcher's own source");
  assert.ok(snapshot().quotas.length && snapshot().quotas.every((q) => q.error === "the launcher is older than holonet: restart it" && q.at && q.limits.length));
  await new Promise((r) => old.close(r));
  writeFileSync(socket, "");
  assert.match(String((await told())[2]), /did not answer/, "killed: nobody listens at what it left");
  rmSync(socket, { force: true });
  assert.deepEqual(await told(), [false, false, "the launcher is not running"], "its folder is there: it is set up, and stopped");
  await refreshPlans();
  assert.equal(snapshot().sources.quotas.ok, true);
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 3600_000 });
  await refreshPlans();
  assert.equal(snapshot().sources.quotas.ok, true, "however long it has been");
  t.mock.timers.reset();
  assert.ok(snapshot().quotas.length && snapshot().quotas.every((q) => q.error === "the launcher is not running" && q.limits.length), "the last numbers stay, as old");
  rmSync(join(dir, "run"), { recursive: true });
  await refreshPlans();
  assert.deepEqual([snapshot().quotas, snapshot().sources.quotas.off], [[], true]);
  assert.deepEqual(await told(), [true, true, null]);
  writeFileSync(join(dir, "run"), "");
  assert.deepEqual(await told(), [true, true, null], "what docker-compose.yml puts there without one is not a folder");
  rmSync(join(dir, "run"));
  mkdirSync(join(dir, "run"));
  await refreshPlans();
  assert.deepEqual([(await told())[0], snapshot().sources.quotas.off], [false, true], "stopped, and nobody had asked for quotas");
});
