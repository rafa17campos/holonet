// What Prometheus does not say any more: it has to be missed, not taken for fine.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.HOLONET_DATA_DIR = mkdtempSync(join(tmpdir(), "holonet-health-"));
const { FORGET_MS, collectHealth, healthFailed, loadHealth } = await import("../server/health.ts");
const { saveSettings, settings } = await import("../server/settings.ts");
const { refreshHealth, refreshInfra, snapshot } = await import("../server/state.ts");
const { refreshTrends, slide, trends, trendsFailed } = await import("../server/trends.ts");
Object.assign(globalThis, { localStorage: { getItem: () => "en", setItem: () => undefined } });
const { healthText } = await import("../web/src/health.ts");

const MIN = 60_000;
const DAY = 86400_000;
type Result = { metric: Record<string, string>; value?: [number, string]; values?: [number, string][] }[];
const host = { id: "server1", role: {}, place: null, nodeJob: "node" };
assert.ok(saveSettings({ ...settings(), prometheusUrl: "http://prometheus.test", hosts: [host] }).ok);

/** Prometheus with these answers by the start of the query, and these queries broken. */
const world: { has: Record<string, Result>; broken: string[] } = { has: {}, broken: [] };
const answers = async (url: string | URL) => {
  const q = new URL(url).searchParams.get("query") ?? "";
  if (world.broken.some((b) => q.startsWith(b))) return new Response("", { status: 503 });
  return Response.json({ status: "success", data: { result: Object.entries(world.has).find(([k]) => q.startsWith(k))?.[1] ?? [] } });
};
const sample = (metric: Record<string, string>, v: number) => ({ metric, value: [0, String(v)] as [number, string] });

test("a backup that goes missing says so, also after a restart, until it is back or given up", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", answers);
  const now = Date.now();
  const states = (list: Awaited<ReturnType<typeof collectHealth>>) => list.map((i) => [i.subject, i.level, i.goneSince ?? null]);
  const backup = { restic_backup_last_success_timestamp_seconds: [sample({ host: "server1" }, now / 1000 - 3600)] };
  world.has = backup;
  let list = await collectHealth([], now);
  assert.deepEqual(states(list), [["server1", "ok", null]]);
  world.has = {};
  list = await collectHealth(list, now + 5 * MIN);
  assert.deepEqual(states(list), [["server1", "ok", null]], "one scrape that did not come");
  list = await collectHealth(loadHealth(), now + 20 * MIN);
  assert.deepEqual(states(list), [["server1", "warn", now]]);
  assert.match(healthText(list[0]), /^no data · data from /);
  assert.deepEqual(states(await collectHealth(list, now + FORGET_MS + MIN)), []);
  assert.deepEqual(loadHealth(), []);
  world.has = backup;
  assert.deepEqual(states(await collectHealth(list, now + 30 * MIN)), [["server1", "ok", null]], "back");
});

test("what is there with nothing to look after, or renewed, is not missing", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", answers);
  const now = Date.now();
  const cert = (print: string, sites: string[]) => ({
    probe_ssl_earliest_cert_expiry: sites.map((s) => sample({ instance: `https://${s}.example.com` }, now / 1000 + 60 * 86400)),
    probe_ssl_last_chain_info: sites.map((s) => sample({ instance: `https://${s}.example.com`, fingerprint_sha256: print }, 1)),
  });
  world.has = {
    tailscale_key_expiry_timestamp_seconds: [sample({ device: "laptop" }, now / 1000 + 90 * 86400)],
    smartmon_device_smart_healthy: [sample({ instance: "a", disk: "/dev/sda" }, 1)],
    ...cert("old", ["a", "b"]),
  };
  const list = await collectHealth([], now);
  assert.equal(list.length, 3);
  world.has = {
    tailscale_key_expiry_timestamp_seconds: [sample({ device: "laptop" }, 0)],
    smartmon_device_smart_healthy: [sample({ instance: "a", disk: "/dev/sda" }, 0)],
    smartmon_device_smart_available: [sample({ instance: "a", disk: "/dev/sda" }, 0)],
    ...cert("new", ["a", "b", "c"]),
  };
  assert.deepEqual((await collectHealth(list, now + 20 * MIN)).map((i) => i.id), ["cert:new"]);
});

test("a query that fails is told with the source, and its rows age", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", answers);
  const now = Date.now();
  world.has = { restic_check_ok: [sample({ repo: "a", location: "b" }, 1)], restic_check_last: [sample({}, now / 1000)] };
  const list = await collectHealth([], now);
  world.broken = ["restic_check_ok"];
  const later = await collectHealth(list, now + 20 * MIN);
  assert.deepEqual(later.map((i) => [i.level, i.goneSince]), [["warn", now]]);
  assert.deepEqual(healthFailed(), ["checkOk"]);
  await refreshHealth();
  await refreshInfra();
  assert.equal(snapshot().sources.prometheus.ok, false);
  assert.match(snapshot().sources.prometheus.error!, /checkOk/);
  world.broken = [];
  await refreshHealth();
  await refreshInfra();
  assert.equal(snapshot().sources.prometheus.ok, true);
});

test("the last 24 hours: one query that fails does not stop the others", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", answers);
  const at = Math.floor(Date.now() / 1000 / 900) * 900;
  const line = (v: number) => [{ ...sample({ job: "node" }, v), values: [[at, String(v)]] as [number, string][] }];
  const size = (v: number) => [sample({ job: "node", mountpoint: "/" }, v)];
  const { QUERIES } = await import("../server/infra.ts");
  const gib = 1024 ** 3;
  world.has = { [QUERIES.cpu]: line(0.1), [QUERIES.mem]: line(0.2), "deriv(node_filesystem": size(-gib / 86400), node_filesystem_avail_bytes: size(10 * gib) };
  await refreshTrends();
  const last = () => [trends().hosts.server1.cpu.at(-1), trends().hosts.server1.mem.at(-1), trends().hosts.server1.forecast?.days];
  assert.deepEqual(last(), [0.1, 0.2, 10]);
  world.has[QUERIES.cpu] = line(0.5);
  world.broken = [QUERIES.mem, "deriv(node_filesystem"];
  await refreshTrends();
  assert.deepEqual(last(), [0.5, 0.2, 10], "the disk that fills up is not forgotten either");
  assert.deepEqual(trendsFailed(), ["24 h mem", "24 h slope"]);
  await refreshInfra();
  assert.match(snapshot().sources.prometheus.error!, /24 h slope/);
  world.broken = [];
  await refreshTrends();
  assert.deepEqual(trendsFailed(), []);
  assert.deepEqual([slide([1, 2, 3], 1), slide([1, 2, 3], 9), slide([1, 2, 3], 0)], [[2, 3, null], [null, null, null], [1, 2, 3]]);
});
