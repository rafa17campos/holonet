// What the real server does by itself: what it takes up when it starts, and
// what a change of the settings starts again.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { HoloState, Trends } from "../shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "holonet-main-"));
process.env.HOLONET_DATA_DIR = dir;
const { db } = await import("../server/db.ts");
const { saveSettings, settings } = await import("../server/settings.ts");

/** A Prometheus that knows the cpu of one machine and nothing else, and another that does not answer. */
const prometheus = createServer((req, res) => {
  const url = new URL(req.url!, "http://x");
  if (!url.pathname.startsWith("/good/")) return void res.writeHead(503).end();
  if (!url.searchParams.get("query")!.includes("node_cpu")) return void res.writeHead(url.pathname.endsWith("_range") ? 200 : 503).end('{"status":"success","data":{"result":[]}}');
  const now = Math.floor(Date.now() / 900_000) * 900;
  res.end(JSON.stringify({ status: "success", data: { result: [{ metric: { job: "node" }, value: [now, "0.5"], values: [[now, "0.5"]] }] } }));
});
await once(prometheus.listen(0, "127.0.0.1"), "listening");
const at = `http://127.0.0.1:${(prometheus.address() as AddressInfo).port}`;

const port = 20000 + Math.floor(Math.random() * 20000);
const base = `http://localhost:${port}`;
const env = { PATH: process.env.PATH, HOME: dir, HOLONET_DATA_DIR: dir, HOLONET_PORT: String(port), HOLONET_LISTEN_HOST: "127.0.0.1", HOLONET_WEB_DIR: dir, HOLONET_LAUNCHER_SOCKET: join(dir, "run/launcher.sock") };
writeFileSync(join(dir, "index.html"), "<!doctype html>");
mkdirSync(join(dir, "run")); // set up, and stopped
assert.ok(saveSettings({ ...settings(), prometheusUrl: `${at}/good`, hosts: [{ id: "server1", role: {}, place: null, nodeJob: "node" }] }).ok);
const HOUR = 3600_000;
const old = Date.now() - 2 * HOUR;
db().prepare("INSERT INTO merges (at, user, ref, title, url, status, settle_at, sure) VALUES (?, 'alice', ?, 't', 'u', 'asked', ?, 1)").run(old, JSON.stringify({ repo: "acme/app", number: 7, head: "a".repeat(40), base: "main", deleteBranch: true }), old);
db().prepare("INSERT INTO jobs (at, user, kind, subject, facts, status, settle_at) VALUES (?, 'alice', 'updates', '', '{}', 'starting', ?)").run(old, old);
db().prepare("INSERT INTO health (id, item, seen_at) VALUES ('backup:server1', ?, ?)").run(JSON.stringify({ id: "backup:server1", kind: "backup", host: "server1", subject: "server1", level: "ok", at: old }), Date.now());
execFileSync(process.execPath, ["server/auth.ts", "set-password", "alice"], { input: "correct horse battery\n", env });
const server = spawn(process.execPath, ["server/main.ts"], { env, stdio: "ignore" });
after(() => (server.kill(), prometheus.close()));

let cookie = "";
const call = (method: string, path: string, body?: unknown) => fetch(base + path, { method, headers: { Cookie: cookie, ...(body ? { "Content-Type": "application/json", "X-Holonet-Write": "1", Origin: base } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
const get = async <T>(path: string) => (await (await call("GET", path)).json()) as T;
const until = async (what: string, is: () => boolean | Promise<boolean>) => {
  for (let i = 0; !(await is()); i++) {
    assert.ok(i < 100, what);
    await new Promise((r) => setTimeout(r, 100));
  }
};
before(async () => {
  await until("the server did not start", () => fetch(`${base}/healthz`).then((r) => r.ok, () => false));
  cookie = (await call("POST", "/api/login", { user: "alice", password: "correct horse battery" })).headers.get("set-cookie")!.split(";")[0];
});

test("when it starts it takes up what was left: merges, launches, health and the launcher", async () => {
  const status = (table: string) => (db().prepare(`SELECT status, error FROM ${table}`).get() as { status: string; error: string | null });
  await until("the merge was not looked into", () => status("merges").status !== "asked");
  assert.deepEqual({ ...status("merges") }, { status: "unknown", error: "GitHub did not say" });
  await until("nor the launch", () => status("jobs").status !== "starting");
  assert.deepEqual((await get<{ jobs: { status: string }[] }>("/api/jobs")).jobs.map((j) => j.status), ["unknown"]);
  await until("nor the launcher", async () => (await get<HoloState>("/api/state")).sources.launcher.error === "the launcher is not running");
  assert.deepEqual((await get<HoloState>("/api/state")).health.map((i) => i.id), ["backup:server1"], "kept from before, with nobody saying anything of it now");
});

test("another Prometheus starts from nothing, also when it does not answer", async () => {
  const cpu = async () => (await get<Trends>("/api/trends")).hosts.server1?.cpu.some((v) => v !== null) ?? false;
  await until("no trends", cpu);
  const now = await get<object>("/api/settings");
  assert.equal((await call("PUT", "/api/settings", { ...now, prometheusUrl: `${at}/bad` })).status, 200);
  await until("the trends of the one before", async () => !(await cpu()));
  assert.deepEqual((await get<HoloState>("/api/state")).health, []);
});
