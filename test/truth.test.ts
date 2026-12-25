// What the map says has to be true: outages that end, machines that go, sources that fail.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Container, HoloEvent, HoloState, HostState } from "../shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "holonet-truth-"));
process.env.HOLONET_DATA_DIR = dir;
process.env.HOLONET_GITHUB_TOKEN_FILE = join(dir, "github.token");
writeFileSync(join(dir, "github.token"), "");
const { diffAlerts, followOutage, recovered, snapshot, viaGithub } = await import("../server/state.ts");
const { makePatch } = await import("../server/patch.ts");
const { applyPatch } = await import("../shared/patch.ts");
const { digest } = await import("../shared/digest.ts");
const { tunnelSilence } = await import("../server/infra.ts");
const { refreshPulls } = await import("../server/github.ts");

const box = (name: string, status = "running"): Container => ({ host: "a", name, image: "acme/app", tag: "1", status, faction: "jawa", stack: null, update: null, vulns: null });
const host = (id: string, containers: Container[] = []): HostState => ({ id, up: true, cpu: null, mem: null, disk: null, uptimeS: null, gpu: null, tunnelConnections: null, containers, containersStale: null, tunnelStale: null, alerts: [] });
const ev = (at: number, kind: HoloEvent["kind"], subject: string, over: Partial<HoloEvent> = {}): HoloEvent => ({ at, kind, host: "a", subject, ...over });
const state = (hosts: HostState[]): HoloState => ({ ...snapshot(), hosts });

test("a patch takes away the machines that are gone, and keeps their order", () => {
  const before = state([host("a", [box("web")]), host("b"), host("c")]);
  const after = state([host("c"), { ...host("a", [box("web")]), cpu: 0.5 }, host("d")]);
  const patch = JSON.parse(JSON.stringify(makePatch(before, after)));
  assert.deepEqual(applyPatch(before, patch).hosts, after.hosts);
  assert.equal(makePatch(after, { ...after, hosts: [{ ...after.hosts[0], cpu: 0.1 }, ...after.hosts.slice(1)] }).hostIds, undefined, "the same machines");
  assert.equal(applyPatch(before, { generatedAt: 9 }).hosts, before.hosts);
});

test("an outage ends in the log even when nobody saw it end", () => {
  const open = new Map<string, HoloEvent>();
  for (const e of [ev(1, "route_down", "web.example.com"), ev(2, "container_down", "db"), ev(3, "container_down", "old"), ev(4, "container_gone", "old"), ev(5, "blockade_start", "3", { host: null })]) followOutage(open, e);
  assert.equal(open.size, 3, "what was removed is not down");
  assert.deepEqual(recovered(open, [], () => false), []);
  const back = recovered(open, [ev(6, "container_up", "db")], () => true);
  assert.deepEqual(back.map((e) => [e.kind, e.subject]), [["route_up", "web.example.com"], ["blockade_end", ""]], "the ones already told are not repeated");
  for (const e of back) followOutage(open, e);
  assert.deepEqual([...open.values()].map((e) => e.subject), ["db"]);
});

test("digest: containers passing by are no news, and one removed is not down", () => {
  const d = digest([ev(1, "container_new", "job-1"), ev(2, "container_gone", "job-1"), ev(3, "container_down", "db"), ev(4, "container_gone", "db"), ev(5, "container_gone", "web"), ev(6, "container_new", "web"), ev(7, "container_gone", "web")], 0);
  assert.deepEqual(d.gone.map((g) => g.subject), ["db", "web"]);
  assert.deepEqual([d.outages.length, d.deployed.length], [0, 0]);
});

test("digest: two alerts with the same name are two", () => {
  const alert = (id: string) => ({ id, name: "Disk", host: "a", severity: "warning", level: "warning" as const, state: "Alerting", summary: "", since: null });
  const fired = diffAlerts([], [alert("disk=/"), alert("disk=/data")]);
  const d = digest([...fired, ...diffAlerts([alert("disk=/"), alert("disk=/data")], [alert("disk=/")])], 0);
  assert.deepEqual(d.alerts.map((a) => a.resolved), [false, true]);
});

test("a tunnel that stops reporting is told after a while, and forgotten after a day", () => {
  const now = 10 * 86400_000;
  assert.equal(tunnelSilence(undefined, now), null, "it never had one");
  assert.equal(tunnelSilence(now - 30_000, now), null);
  assert.equal(tunnelSilence(now - 120_000, now), now - 120_000);
  assert.equal(tunnelSilence(now - 2 * 86400_000, now), null);
});

test("GitHub: off without a token, an error when it does not answer", async (ctx) => {
  await viaGithub("pulls", refreshPulls);
  assert.equal(snapshot().sources.github.off, true);
  writeFileSync(join(dir, "github.token"), "x");
  let answer: unknown = { data: null, errors: [{ message: "Bad credentials" }] };
  ctx.mock.method(globalThis, "fetch", async () => Response.json(answer));
  await viaGithub("pulls", refreshPulls);
  assert.deepEqual([snapshot().sources.github.ok, snapshot().sources.github.error], [false, "github: Bad credentials"]);
  const before = snapshot();
  await viaGithub("sessions", async () => {});
  assert.equal(snapshot().sources.github.ok, false, "another part answering does not hide it");
  answer = { data: { viewer: { repositories: { nodes: [] } } } };
  await viaGithub("pulls", refreshPulls);
  assert.equal(snapshot().sources.github.ok, true);
  assert.equal(makePatch(before, snapshot()).sources?.github.ok, true, "the open pages are told");
});
