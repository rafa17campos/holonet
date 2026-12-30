// What to do about a container's critical CVEs, from Prometheus to the mark on the map.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Container } from "../shared/types.ts";

process.env.HOLONET_DATA_DIR = mkdtempSync(join(tmpdir(), "holonet-fix-"));
const { fixAction, fixUrgent, fixWaiting } = await import("../shared/fix.ts");
const { collectInfra } = await import("../server/infra.ts");
const { saveSettings, settings } = await import("../server/settings.ts");
const { snooze, snoozes, updateKey, withSnoozes } = await import("../server/snooze.ts");

const vulns = (fixableCritical: number, exploited?: number) => ({ critical: 1, high: 0, medium: 0, low: 0, fixableCritical, fixableHigh: 0, ...(exploited ? { exploited } : {}) });
const update = { tag: "2.0", kind: "major" };

test("a patched critical CVE is red only when there is something to do, or it is being exploited", () => {
  const says = (c: Pick<Container, "vulns" | "update" | "built" | "updateSnoozed">) => [fixAction(c), fixUrgent(c), fixWaiting(c)];
  assert.deepEqual(says({ vulns: vulns(1), update }), ["update", true, false]);
  assert.deepEqual(says({ vulns: vulns(1), update: null, built: true }), ["rebuild", true, false]);
  assert.deepEqual(says({ vulns: vulns(1), update: null }), ["wait", false, true]);
  assert.deepEqual(says({ vulns: vulns(1), update: null, updateSnoozed: true }), ["snoozed", false, true]);
  assert.deepEqual(says({ vulns: vulns(1, 1), update: null }), ["wait", true, false]);
  assert.deepEqual(says({ vulns: vulns(0), update }), [null, false, false], "nobody has patched it");
  assert.deepEqual(says({ vulns: vulns(0, 1), update: null }), [null, false, false]);
  assert.deepEqual(says({ vulns: null, update }), [null, false, false]);
});

test("collectInfra tells the images built on the machine and the exploited CVEs", async (ctx) => {
  assert.ok(saveSettings({
    ...settings(), prometheusUrl: "http://prometheus.test",
    hosts: [{ id: "server1", role: { es: "", en: "" }, place: null, lanIp: null, nodeJob: null, winJob: null, ohmJob: null, wudWatcher: "server1", diskMount: null, memNormal: null }],
  }).ok);
  let failing = "";
  const box = (name: string, over = {}) => ({ metric: { watcher: "server1", name, image_name: `acme/${name}`, image_tag_value: "1.0", status: "running", update_available: "false", result_digest: "undefined", ...over }, value: [0, "1"] });
  const of = (container: string, value: string, more = {}) => ({ metric: { host: "server1", container, ...more }, value: [0, value] });
  const answers: Record<string, unknown[]> = {
    wud_containers: [box("mine"), box("theirs"), box("mirrored", { result_digest: "sha256:abc" })],
    vulnwatch_deployment_vulnerabilities_fixable: ["mine", "theirs", "mirrored"].map((n) => of(n, "1", { severity: "CRITICAL" })),
    vulnwatch_deployment_vulnerabilities_kev: [of("mine", "0"), of("theirs", "2"), of("unknown", "1")],
    vulnwatch_sbom_image_size_bytes: [of("mine", "1000"), of("mirrored", "1000")],
  };
  ctx.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const q = new URL(url).searchParams.get("query")!;
    return q === failing ? new Response("", { status: 503 }) : Response.json({ status: "success", data: { result: answers[q] ?? [] } });
  });
  const read = async (prev: Parameters<typeof collectInfra>[0] = []) => (await collectInfra(prev)).hosts;
  const told = (hosts: Awaited<ReturnType<typeof read>>) => hosts[0].containers.map((c) => [c.name, fixAction(c), c.vulns?.exploited ?? 0]);
  const expected = [["mine", "rebuild", 0], ["mirrored", "wait", 0], ["theirs", "wait", 2]];
  const first = await read();
  assert.deepEqual(told(first), expected, "one that a registry has is not ours, wherever it was read");
  failing = "vulnwatch_sbom_image_size_bytes";
  assert.deepEqual(told(await read(first)), expected, "a query that fails changes nothing");
});

test("putting off the update of a container with a critical CVE is not being on the newest image", () => {
  const c: Container = { host: "server1", name: "web", image: "acme/web", tag: "1.0", status: "running", faction: "jawa", stack: null, update, vulns: vulns(1) };
  const hosts = [{ id: "server1", up: true, cpu: null, mem: null, disk: null, uptimeS: null, gpu: null, tunnelConnections: null, containers: [c], containersStale: null, tunnelStale: null, alerts: [] }];
  assert.equal(typeof snooze({ key: updateKey(c), for: "1w" }, hosts, [], "alice"), "object");
  assert.equal(fixAction(withSnoozes(hosts, [], snoozes()).hosts[0].containers[0]), "snoozed");
});
