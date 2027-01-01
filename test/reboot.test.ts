// Machines that wait for a reboot, from Prometheus to the words of the row.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.HOLONET_DATA_DIR = mkdtempSync(join(tmpdir(), "holonet-reboot-"));
const { buildHealth, collectHealth } = await import("../server/health.ts");
const { saveSettings, settings } = await import("../server/settings.ts");
Object.assign(globalThis, { localStorage: { getItem: () => "en", setItem: () => undefined } });
const { healthText } = await import("../web/src/health.ts");

const DAY = 86400_000;
const sample = (instance: string, job: string, v: number) => ({ metric: { instance, job }, value: [0, String(v)] as [number, string] });

test("without the query that dates it, a reboot still shows, and goes away when done", async (ctx) => {
  assert.ok(saveSettings({ ...settings(), prometheusUrl: "http://prometheus.test" }).ok);
  let pending = 1;
  let broken = "";
  const clear = Math.floor(Date.now() / 1000) - 2 * 86400;
  ctx.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const q = new URL(url).searchParams.get("query") ?? "";
    const dates = q.includes("node_reboot_required == 0");
    if ((broken === "dates" && dates) || broken === "all") return new Response("", { status: 503 });
    const result = dates ? [sample("server1:9100", "node", clear)] : q === "node_reboot_required" ? [sample("server1:9100", "node", pending)] : [];
    return Response.json({ status: "success", data: { result } });
  });
  const states = (items: Awaited<ReturnType<typeof collectHealth>>) => items.map((i) => [i.subject, i.level, i.at]);
  broken = "dates";
  let items = await collectHealth([]);
  assert.deepEqual(states(items), [["server1", "warn", null]], "also just after starting");
  broken = "";
  items = await collectHealth(items);
  assert.deepEqual(states(items), [["server1", "warn", clear * 1000]]);
  broken = "all";
  items = await collectHealth(items);
  assert.deepEqual(states(items), [["server1", "warn", clear * 1000]], "no answer: the old row stays");
  broken = "dates";
  pending = 0;
  assert.deepEqual(states(await collectHealth(items)), [["server1", "ok", null]], "rebooted");
});

test("the date of a reboot comes from the same job, not only the same instance", () => {
  const items = buildHealth({ reboot: [sample("server1:9100", "node", 1)], rebootClear: [sample("server1:9100", "other", 1000)] }, () => null);
  assert.deepEqual(items.map((i) => i.at), [null]);
});

test("what the row of a reboot says", () => {
  const row = (level: "ok" | "warn", at: number | null) => healthText({ id: "r", kind: "reboot", host: null, subject: "server1", level, at });
  assert.equal(row("ok", null), "not needed");
  assert.equal(row("warn", null), "pending");
  assert.match(row("warn", Date.now() - 3 * DAY), /^pending \(it was not 3\s?d.* ago\)$/);
});
