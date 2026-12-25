// Updates told apart by image, things put off, and what a waiting session asks.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Alert, Container, HoloEvent, HostState } from "../shared/types.ts";

process.env.HOLONET_DATA_DIR = mkdtempSync(join(tmpdir(), "holonet-review-"));
const { noteImages } = await import("../server/images.ts");
const { alertKey, dropSpent, snooze, snoozes, updateKey, wake, withSnoozes } = await import("../server/snooze.ts");
const { pendingCall } = await import("../server/sessions.ts");
const { collectInfra } = await import("../server/infra.ts");
const { saveSettings, settings } = await import("../server/settings.ts");
const { digest } = await import("../shared/digest.ts");

const DAY = 86400_000;
const box = (name: string, tag: string, imageId: string, update: string | null = null): Container => ({
  host: "server1", name, image: "acme/app", tag, imageId, status: "running", faction: "jawa", stack: null, update: update ? { tag: update, kind: "minor" } : null, vulns: null,
});
const alert = (id: string, over: Partial<Alert> = {}): Alert => ({ id, name: "Disk", host: "server1", severity: "warning", level: "warning", state: "Alerting", summary: "9 % free", since: null, ...over });
const server = (containers: Container[], alerts: Alert[] = []): HostState => ({ id: "server1", up: true, cpu: null, mem: null, disk: null, uptimeS: null, gpu: null, tunnelConnections: null, containers, containersStale: null, tunnelStale: null, alerts });

test("noteImages: an update is another image under the same name, also a rebuild of the same tag", () => {
  assert.deepEqual(noteImages([box("web", "1.0", "a"), box("app", "local", "x")], 1000), [], "met for the first time");
  assert.deepEqual(noteImages([box("web", "1.0", "a"), box("app", "local", "x")], 2000), []);
  const [web, app] = noteImages([box("web", "1.1", "b"), box("app", "local", "y")], 3000);
  assert.deepEqual([web.kind, web.subject, web.detail], ["container_updated", "web", "1.0 → 1.1"]);
  assert.deepEqual([app.subject, app.detail], ["app", "local"]);
  assert.deepEqual(noteImages([box("web", "1.1", "b")], 4000), []);
  // stopped for a while, back with another image
  assert.equal(noteImages([box("app", "local", "z")], 5000).length, 1);
  // the same image under another tag is not an update, but the tag is kept
  assert.deepEqual(noteImages([box("web", "stable", "b")], 6000), []);
  assert.equal(noteImages([box("web", "1.2", "c")], 7000)[0].detail, "stable → 1.2");
  noteImages([box("web", "1.2", "c")], 40 * DAY);
  assert.deepEqual(noteImages([box("app", "local", "new")], 40 * DAY + 1), [], "forgotten after a month");
});

test("digest: several updates in a row go from the first version to the last", () => {
  const ev = (kind: HoloEvent["kind"], at: number, detail?: string): HoloEvent => ({ at, kind, host: "server1", subject: "web", detail });
  const d = digest([ev("update_available", 1, "1.1"), ev("container_gone", 2), ev("container_updated", 3, "1.0 → 1.1"), ev("container_updated", 4, "1.1 → 1.2")], 0);
  assert.deepEqual(d.deployed.map((x) => x.detail), ["1.0 → 1.2"]);
  assert.equal(d.gone.length + d.updates.length, 0);
});

test("an update put off until the next version comes back with it", () => {
  const now = 1000 * DAY;
  const at = (version: string | null) => [server([box("db", "18.7", "a", version)])];
  assert.equal(typeof snooze({ key: updateKey({ host: "server1", name: "nope" }), for: "1w" }, at("19.0"), [], "alice", now), "string");
  assert.equal(typeof snooze({ key: "update:server1/db", for: "resolved" }, at("19.0"), [], "alice", now), "string");
  assert.equal(typeof snooze({ key: "update:server1/db", for: "toString" }, at("19.0"), [], "alice", now), "string");
  assert.equal(typeof snooze({ key: "update:server1/db", for: "version" }, at("digest"), [], "alice", now), "string");
  assert.equal(typeof snooze({ key: "update:server1/db", for: "version", reason: " a major \n" }, at("19.0"), [], "alice", now), "object");
  const quiet = withSnoozes(at("19.0"), [], snoozes(), now);
  assert.equal(quiet.hosts[0].containers[0].update, null);
  assert.deepEqual(quiet.snoozed.map((s) => [s.kind, s.subject, s.detail, s.reason, s.user]), [["update", "db", "19.0", "a major", "alice"]]);
  dropSpent(at("19.0"), [], now);
  dropSpent([server([])], [], now);
  assert.equal(snoozes().size, 1, "still on offer, or the container is away for a moment");
  assert.equal(withSnoozes(at("19.1"), [], snoozes(), now).hosts[0].containers[0].update?.tag, "19.1");
  dropSpent(at("19.1"), [], now);
  assert.equal(snoozes().size, 0);
});

test("an alert put off until it resolves, or until a date", () => {
  const now = 1000 * DAY;
  const a = alert("alertname=Disk,host=server1");
  const stray = alert("alertname=Job", { host: null });
  snooze({ key: alertKey(a), for: "resolved" }, [], [a, stray], "alice", now);
  snooze({ key: alertKey(stray), for: "1d" }, [], [a, stray], "alice", now);
  const quiet = withSnoozes([server([], [a])], [stray], snoozes(), now);
  assert.deepEqual([quiet.hosts[0].alerts.length, quiet.strayAlerts.length, quiet.snoozed.length], [0, 0, 2]);
  dropSpent([], null, now);
  assert.equal(snoozes().size, 2, "Grafana did not answer: nothing resolved");
  dropSpent([], [stray], now);
  assert.deepEqual([...snoozes().keys()], [alertKey(stray)]);
  assert.equal(withSnoozes([], [stray], snoozes(), now + 2 * DAY).strayAlerts.length, 1);
  dropSpent([], [], now + 2 * DAY);
  assert.equal(snoozes().size, 0);
  assert.equal(wake("alert:x"), false);
});

test("pendingCall: the call without a result, not the ones answered or left behind", () => {
  const use = (id: string, name: string, input: unknown) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
  const result = (id: string) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id }] } });
  const says = { type: "user", message: { content: [{ type: "text", text: "leave it" }] } };
  assert.equal(pendingCall([use("1", "Read", { file_path: "/a" }), result("1"), use("2", "Bash", { command: "git push", description: "Push" })]), "Bash: git push");
  assert.equal(pendingCall([use("1", "AskUserQuestion", { questions: [{ question: "Which one?" }] })]), "Which one?");
  assert.equal(pendingCall([use("1", "ExitPlanMode", {})]), "ExitPlanMode");
  assert.equal(pendingCall([use("1", "Bash", { command: "ls" }), says]), null);
  assert.equal(pendingCall([{ ...use("1", "Bash", { command: "ls" }), isSidechain: true }]), null);
});

test("a WUD that goes quiet keeps the containers it last told of, and says since when", async (ctx) => {
  assert.ok(saveSettings({
    ...settings(), prometheusUrl: "http://prometheus.test",
    hosts: [{ id: "server1", role: { es: "", en: "" }, place: null, lanIp: null, nodeJob: null, winJob: null, ohmJob: null, wudWatcher: "server1", diskMount: null, memNormal: null }],
  }).ok);
  let wud: "ok" | "quiet" | "fails" = "quiet";
  ctx.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const isWud = new URL(url).searchParams.get("query") === "wud_containers";
    if (isWud && wud === "fails") return new Response("", { status: 503 });
    const result = isWud && wud === "ok" ? [{ metric: { watcher: "server1", name: "web", image_name: "acme/web", image_tag_value: "1.0", status: "running" }, value: [0, "1"] }] : [];
    return Response.json({ status: "success", data: { result } });
  });
  ctx.mock.timers.enable({ apis: ["Date"], now: 1000 * DAY });
  let hosts: HostState[] = [];
  const read = async () => {
    ({ hosts } = await collectInfra(hosts));
    return [hosts[0].containers.map((c) => c.name), hosts[0].containersStale];
  };
  assert.deepEqual(await read(), [[], 0], "never heard of since the start");
  wud = "ok";
  assert.deepEqual(await read(), [["web"], null]);
  wud = "quiet";
  ctx.mock.timers.tick(30_000);
  assert.deepEqual(await read(), [["web"], null], "one missed scrape");
  ctx.mock.timers.tick(90_000);
  assert.deepEqual(await read(), [["web"], 1000 * DAY]);
  wud = "fails";
  assert.deepEqual(await read(), [["web"], 1000 * DAY], "Prometheus failing changes nothing");
  wud = "ok";
  assert.deepEqual(await read(), [["web"], null]);
});
