// Unit tests for the server's pure parts: run with `npm test`.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.HOLONET_DATA_DIR = mkdtempSync(join(tmpdir(), "holonet-test-"));

const { emptySettings, factionOf, loadSettings, saveSettings, settings, validateSettings } = await import("../server/settings.ts");
const { alertId } = await import("../server/infra.ts");
const { makePatch, stableKey } = await import("../server/patch.ts");
const { isBlockade } = await import("../server/routes.ts");
const { applyLanSettings, classify, hinted, hostsOf, isRandomMac, mergeLan, parseDns, readArp, tidyName, withHa } = await import("../server/lan.ts");
const { applyHook, collectHookSessions, notificationState, parseHookBody } = await import("../server/sessions.ts");
const { debounceDown, diffSessions } = await import("../server/state.ts");
const { trimEvents, MAX_SESSION_EVENTS } = await import("../shared/events.ts");
import type { HoloEvent, HoloState, HostState, LanDevice, Session } from "../shared/types.ts";

test("factionOf tries the name before the image", () => {
  assert.equal(factionOf("immich-web", "nginx"), "protocol");
  assert.equal(factionOf("cloudflared-tunnel", "cloudflare/cloudflared"), "trooper");
  assert.equal(factionOf("my-proxy", "nginx"), "trooper");
  assert.equal(factionOf("whatever", "acme/thing"), "jawa");
  assert.equal(factionOf("hermes", "nousresearch/hermes"), "bb8");
});

test("isBlockade tells TLS interception from real failures", () => {
  assert.equal(isBlockade("DEPTH_ZERO_SELF_SIGNED_CERT"), true);
  assert.equal(isBlockade("ERR_TLS_CERT_ALTNAME_INVALID"), true);
  assert.equal(isBlockade("ECONNREFUSED"), false);
  assert.equal(isBlockade("TimeoutError"), false);
});

test("alertId keeps two alerts with the same name apart", () => {
  const a = alertId({ alertname: "DiskFull", host: "alpha", mountpoint: "/" });
  const b = alertId({ alertname: "DiskFull", host: "alpha", mountpoint: "/data" });
  assert.notEqual(a, b);
  assert.equal(alertId({ b: "2", a: "1" }), alertId({ a: "1", b: "2" }));
});

test("parseHookBody rejects bad input and trims long fields", () => {
  assert.equal(parseHookBody({ host: "x", event: { session_id: 123, hook_event_name: "Stop" } }), "bad event");
  assert.equal(parseHookBody({ host: "BAD HOST!", event: { session_id: "a", hook_event_name: "Stop" } }), "bad host");
  assert.notEqual(typeof parseHookBody({ host: "x", event: { session_id: "--version", hook_event_name: "Stop" } }), "object", "an option, not an id");
  assert.equal(parseHookBody(null), "bad body");
  const r = parseHookBody({ host: "Beta", event: { session_id: "abc-1", hook_event_name: "UserPromptSubmit", prompt: "x".repeat(10_000) }, registry: { kind: "k".repeat(100_000) } });
  assert.ok(typeof r === "object");
  assert.equal(r.host, "beta");
  assert.equal(r.event.prompt!.length, 2000);
  assert.equal(r.registry!.kind!.length, 40);
});

test("notificationState: idle reminders are not questions", () => {
  assert.equal(notificationState("idle_prompt", "Claude is waiting for your input"), "idle");
  assert.equal(notificationState("permission_prompt", "Claude needs your permission to use Bash"), "waiting");
  assert.equal(notificationState("auth_success", null), null);
  // old hooks without the type
  assert.equal(notificationState(null, "Claude is waiting for your input"), "idle");
  assert.equal(notificationState(null, "Claude needs your permission to use Bash"), "waiting");
});

test("applyHook drops a report that arrives after a newer one", () => {
  const ev = (name: string, sentAt: number) => ({ host: "testhost", sentAt, event: { session_id: "order-1", hook_event_name: name, prompt: "hola" } });
  assert.equal(applyHook(ev("UserPromptSubmit", 1000)), null);
  assert.equal(applyHook(ev("Stop", 3000)), null);
  // the prompt report overtook by the Stop one arrives late: ignored
  assert.equal(applyHook(ev("UserPromptSubmit", 2000)), null);
  const s = collectHookSessions(new Set()).find((x) => x.id === "order-1");
  assert.equal(s?.state, "idle");
});

test("a clock far ahead does not leave a session deaf to what comes next", () => {
  const now = Date.now();
  const ev = (name: string, sentAt: number) => ({ host: "testhost", sentAt, event: { session_id: "ahead-1", hook_event_name: name, prompt: "hola" } });
  const state = () => collectHookSessions(new Set()).find((x) => x.id === "ahead-1")?.state;
  applyHook(ev("UserPromptSubmit", now + 365 * 86400_000), now);
  applyHook(ev("Stop", now + 1000), now + 1000);
  assert.equal(state(), "idle", "the clock was put right");
  applyHook(ev("UserPromptSubmit", now + 3000), now + 3000);
  applyHook(ev("Stop", now + 2000), now + 3000);
  assert.equal(state(), "busy", "and the order counts again");
});

test("a clock that is always ahead still tells which report came first", () => {
  const now = Date.now();
  const hour = 3600_000;
  const ev = (name: string, sentAt: number) => applyHook({ host: "testhost", sentAt: sentAt + hour, event: { session_id: "fast-1", hook_event_name: name, prompt: "hola" } }, now);
  ev("UserPromptSubmit", now);
  ev("Stop", now + 2000);
  ev("UserPromptSubmit", now + 1000);
  assert.equal(collectHookSessions(new Set()).find((x) => x.id === "fast-1")?.state, "idle", "the prompt arrived late");
});

test("so many machines can report, and the ones in the settings keep their place", () => {
  const now = Date.now();
  const from = (host: string, at: number) => applyHook({ host, event: { session_id: `many-${host}`, hook_event_name: "Stop" } }, at);
  loadSettings();
  const kept = settings();
  assert.ok(saveSettings({ ...kept, hosts: [hostSettings("mine")] }).ok);
  from("mine", now - 5000);
  for (let i = 0; i < 120; i++) from(`made-up-${i}`, now - 4000 + i);
  const hosts = new Set(collectHookSessions(new Set()).map((s) => s.host));
  assert.equal(hosts.size, 50);
  assert.deepEqual([hosts.has("mine"), hosts.has("made-up-119"), hosts.has("made-up-0")], [true, true, false]);
  assert.ok(saveSettings({ ...settings(), hosts: kept.hosts }).ok);
});

test("an idle reminder clears a session stuck as busy", () => {
  applyHook({ host: "testhost", event: { session_id: "stuck-1", hook_event_name: "UserPromptSubmit", prompt: "go" } });
  applyHook({ host: "testhost", event: { session_id: "stuck-1", hook_event_name: "Notification", notification_type: "idle_prompt", message: "Claude is waiting for your input" } });
  assert.equal(collectHookSessions(new Set()).find((x) => x.id === "stuck-1")?.state, "idle");
});

const session = (key: string, state: Session["state"]): Session => ({
  key, host: "h", source: "hook", id: key, name: key, project: "p", kind: "interactive", entrypoint: null, rc: null,
  state, stateSince: 0, startedAt: 0, mission: null, lastPrompt: null, message: null, pr: null, version: null,
});

test("diffSessions: forgetting an offline session is not an ending", () => {
  assert.deepEqual(diffSessions([session("a", "offline")], []), []);
  assert.equal(diffSessions([session("a", "idle")], [])[0]?.kind, "session_ended");
  assert.equal(diffSessions([session("a", "busy")], [session("a", "idle")])[0]?.kind, "session_done");
});

const host = (id: string, up: boolean | null): HostState => ({ id, up, cpu: null, mem: null, disk: null, uptimeS: null, gpu: null, tunnelConnections: null, containers: [], containersStale: null, tunnelStale: null, alerts: [] });

test("debounceDown needs two bad readings in a row", () => {
  const streak = new Map<string, number>();
  let hosts = [host("a", true)];
  hosts = debounceDown(hosts, [host("a", false)], streak);
  assert.equal(hosts[0].up, true);
  hosts = debounceDown(hosts, [host("a", false)], streak);
  assert.equal(hosts[0].up, false);
  hosts = debounceDown(hosts, [host("a", true)], streak);
  assert.equal(hosts[0].up, true);
  assert.equal(streak.size, 0);
});

test("trimEvents caps session events so infra events survive", () => {
  const ev = (kind: HoloEvent["kind"], i: number): HoloEvent => ({ at: i, kind, host: "h", subject: String(i) });
  const list = [...Array.from({ length: 120 }, (_, i) => ev("session_done", 1000 - i)), ...Array.from({ length: 20 }, (_, i) => ev("host_down", 500 - i))];
  const out = trimEvents(list);
  assert.equal(out.filter((e) => e.kind === "session_done").length, MAX_SESSION_EVENTS);
  assert.equal(out.filter((e) => e.kind === "host_down").length, 20);
});

const state = (over: Partial<HoloState> = {}): HoloState => ({
  generatedAt: 1,
  hosts: [{ ...host("a", true), cpu: 0.1, containers: [{ host: "a", name: "c", image: "i", tag: "t", status: "running", faction: "jawa", stack: null, update: null, vulns: null }] }],
  sessions: [],
  routes: [],
  events: [],
  strayAlerts: [],
  lan: [],
  settings: emptySettings(),
  health: [],
  snoozed: [], pulls: [], worktrees: [], quotas: [],
  sources: {
    prometheus: { ok: true, error: null, at: 1 },
    grafana: { ok: true, error: null, at: 1 },
    sessions: { ok: true, error: null, at: 1 },
    routes: { ok: true, error: null, at: 1 },
    lan: { ok: true, error: null, at: 1 },
    github: { ok: true, error: null, at: null, off: true },
    quotas: { ok: true, error: null, at: null, off: true },
    launcher: { ok: true, error: null, at: null, off: true },
  },
  ...over,
});

test("stableKey ignores timestamps; makePatch sends only what changed", () => {
  const a = state();
  const b = state({ generatedAt: 2, sources: { ...a.sources, sessions: { ok: true, error: null, at: 99 } } });
  assert.equal(stableKey(a), stableKey(b));
  const c = state({ hosts: [{ ...a.hosts[0], cpu: 0.5 }] });
  const p = makePatch(a, c);
  assert.equal(p.hosts?.length, 1);
  assert.equal(p.hosts![0].containers, undefined, "unchanged containers are left out");
  assert.equal(p.sessions, undefined);
  const e1: HoloEvent = { at: 1, kind: "host_up", host: "a", subject: "a" };
  const e2: HoloEvent = { at: 2, kind: "host_down", host: "a", subject: "a" };
  const q = makePatch(state({ events: [e1] }), state({ events: [e2, e1] }));
  assert.deepEqual(q.newEvents, [e2]);
});

test("alertLevel reads the severity label", async () => {
  const { alertLevel } = await import("../server/infra.ts");
  assert.equal(alertLevel("critical"), "critical");
  assert.equal(alertLevel("CRITICAL"), "critical");
  assert.equal(alertLevel("warning"), "warning");
  assert.equal(alertLevel("info"), "info");
  assert.equal(alertLevel(undefined), "warning");
  assert.equal(alertLevel("whatever"), "warning");
});

test("Journal appends lines, skips a torn one and compacts atomically", async () => {
  const { appendFileSync, existsSync, readFileSync } = await import("node:fs");
  const { Journal } = await import("../server/journal.ts");
  const path = join(process.env.HOLONET_DATA_DIR!, "j-test.jsonl");
  const j = new Journal<{ n: number }>(path, 200);
  for (let n = 0; n < 5; n++) j.append({ n });
  appendFileSync(path, '{"n": 99'); // power cut mid-line
  assert.deepEqual(j.read().map((x) => x.n), [0, 1, 2, 3, 4]);
  for (let n = 5; n < 30; n++) j.append({ n });
  assert.equal(j.oversized, true);
  j.compact(j.read().slice(-3));
  assert.equal(j.oversized, false);
  assert.equal(existsSync(`${path}.tmp`), false);
  assert.equal(readFileSync(path, "utf8").trim().split("\n").length, 3);
});

test("a journal that stays big after compacting waits until it doubles", async () => {
  const { Journal } = await import("../server/journal.ts");
  const j = new Journal<{ n: number }>(join(process.env.HOLONET_DATA_DIR!, "j-big.jsonl"), 200);
  const many = Array.from({ length: 40 }, (_, n) => ({ n: 100 + n })); // 400 bytes
  j.compact(many);
  let added = 0;
  for (; !j.oversized; added++) j.append({ n: 100 });
  assert.equal(added, 41);
});

test("hook sessions survive a restart from the journal, tombstones included", async () => {
  const { readFileSync } = await import("node:fs");
  applyHook({ host: "testhost", event: { session_id: "persist-1", hook_event_name: "UserPromptSubmit", prompt: "hola" } });
  const lines = readFileSync(join(process.env.HOLONET_DATA_DIR!, "hook-sessions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const last = lines.filter((l) => l.key === "testhost/persist-1").at(-1);
  assert.equal(last.state, "busy");
  assert.equal(last.lastPrompt, "hola");
});

test("hostsOf lists the usable addresses and refuses big ranges", () => {
  const all = hostsOf("10.20.30.0/24");
  assert.equal(all.length, 254);
  assert.equal(all[0], "10.20.30.1");
  assert.equal(all.at(-1), "10.20.30.254");
  assert.throws(() => hostsOf("10.0.0.0/8"));
  assert.throws(() => hostsOf("203.0.113.0/24"), /not a home network/);
});

test("readArp keeps complete entries of the subnet", () => {
  const text = [
    "IP address       HW type     Flags       HW address            Mask     Device",
    "10.20.30.1       0x1         0x2         00:1A:2B:3C:4D:5E     *        eth0",
    "10.20.30.117     0x1         0x0         00:00:00:00:00:00     *        eth0",
    "172.17.0.2       0x1         0x2         02:42:ac:11:00:02     *        docker0",
  ].join("\n");
  assert.deepEqual([...readArp("10.20.30.0/24", text)], [["10.20.30.1", "00:1a:2b:3c:4d:5e"]]);
  assert.equal(isRandomMac("da:00:00:00:00:01"), true);
  assert.equal(isRandomMac("00:1a:2b:3c:4d:5e"), false);
});

test("parseDns reads PTR, SRV, TXT and A records with compression", () => {
  const name = (s: string) => Buffer.concat([...s.split(".").map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])), Buffer.from([0])]);
  const rr = (n: Buffer, type: number, data: Buffer) => {
    const h = Buffer.alloc(10);
    h.writeUInt16BE(type, 0);
    h.writeUInt16BE(1, 2);
    h.writeUInt16BE(data.length, 8);
    return Buffer.concat([n, h, data]);
  };
  const header = Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 3, 0, 0, 0, 1]);
  const ptrName = name("_ipp._tcp.local"); // at offset 12
  const ptr = rr(ptrName, 12, Buffer.concat([Buffer.from([7]), Buffer.from("Printer"), Buffer.from([0xc0, 12])]));
  const srvData = Buffer.concat([Buffer.from([0, 0, 0, 0, 0x02, 0x77]), name("hp.local")]);
  const srv = rr(Buffer.from([0xc0, 12]), 33, srvData);
  const txt = rr(Buffer.from([0xc0, 12]), 16, Buffer.concat([Buffer.from([8]), Buffer.from("ty=Desk1")]));
  const a = rr(name("hp.local"), 1, Buffer.from([10, 20, 30, 108]));
  const out = parseDns(Buffer.concat([header, ptr, srv, txt, a]));
  assert.deepEqual(out.map((r) => r.type), [12, 33, 16, 1]);
  assert.equal(out[0].data, "Printer._ipp._tcp.local");
  assert.deepEqual(out[1].data, { port: 631, target: "hp.local" });
  assert.deepEqual(out[2].data, ["ty=Desk1"]);
  assert.equal(out[3].data, "10.20.30.108");
});

test("tidyName drops machine-made names and decorations", () => {
  assert.equal(tidyName("nas1 [00:1a:2b:3c:4d:5e]"), "nas1");
  assert.equal(tidyName("Gateway (10.20.30.2)"), "Gateway");
  assert.equal(tidyName("28c2e26481fa4b809f935b367a251523"), null);
  assert.equal(tidyName("40D7EA5B132D5B1B-040A5F7902540701._matter._tcp.local"), null);
  assert.equal(tidyName("linux-2"), null);
  assert.equal(tidyName("SpotifyConnect #2"), null);
  assert.equal(tidyName("Living room TV"), "Living room TV");
});

test("classify recognises the usual suspects", () => {
  const base = { ip: "10.20.30.9", mac: "00:11:22:33:44:55", maker: null, gateway: false, ports: [] as number[], mdns: undefined, upnp: undefined, netbios: undefined, web: [], ssh: null };
  const mdns = (services: string[]) => ({ names: new Set<string>(), instances: new Set<string>(), services: new Set(services), txt: new Map<string, string>() });
  assert.equal(classify({ ...base, gateway: true, maker: "TP-Link Systems Inc" }).what, "router");
  assert.equal(classify({ ...base, maker: "QNAP Systems, Inc.", ports: [8123] }).what, "nas");
  assert.equal(classify({ ...base, maker: "HP Inc.", mdns: mdns(["_ipp._tcp"]) }).kind, "printer");
  assert.equal(classify({ ...base, maker: "Arcadyan Corporation", ports: [8009] }).what, "cast_tv");
  assert.equal(classify({ ...base, maker: "Amazon Technologies Inc.", mdns: mdns(["_matter._tcp"]) }).what, "echo");
  assert.equal(classify({ ...base, mac: "da:00:00:00:00:01" }).what, "private_mac");
  assert.equal(classify({ ...base, ports: [3389] }).what, "windows_pc");
  const linux = classify({ ...base, ports: [22], ssh: "SSH-2.0-OpenSSH_10.0p2 Debian-7" });
  assert.deepEqual([linux.what, linux.brand], ["linux", "Debian"]);
  assert.equal(classify({ ...base, maker: "Shenzhen Nobody Co., Ltd" }).brand, "Shenzhen Nobody");
});

test("mergeLan keeps firstSeen, marks missing devices offline and forgets old ones", () => {
  const dev = (mac: string, over: Partial<LanDevice> = {}): LanDevice => ({
    mac, ip: "10.20.30.9", maker: null, randomMac: false, names: [], kind: "unknown", what: "unknown", brand: null, note: null, labelled: false,
    model: null, host: null, ports: [], services: [], firstSeen: 0, lastSeen: 0, online: true, ...over,
  });
  const now = 100 * 86400_000;
  const prev = [dev("aa", { firstSeen: 5, lastSeen: now - 1000 }), dev("bb", { lastSeen: now - 1000 }), dev("cc", { lastSeen: now - 40 * 86400_000 })];
  const { devices, fresh } = mergeLan(prev, [dev("aa", { firstSeen: now }), dev("dd")], now);
  assert.deepEqual(fresh.map((d) => d.mac), ["dd"]);
  assert.deepEqual(devices.map((d) => [d.mac, d.online]), [["aa", true], ["dd", true], ["bb", false]]);
  assert.equal(devices[0].firstSeen, 5);
  assert.equal(devices[0].lastSeen, now);
});

const hostSettings = (id: string, over: Record<string, unknown> = {}) => ({
  id, role: { es: "", en: "" }, place: null, lanIp: null, nodeJob: null, winJob: null, ohmJob: null, wudWatcher: null, diskMount: null, memNormal: null, ...over,
});

test("validateSettings accepts a full document and rejects the dangerous bits", () => {
  const good = {
    ...emptySettings(),
    prometheusUrl: "http://10.0.0.5:9090/",
    lanCidr: "10.20.30.0/24",
    hosts: [hostSettings("alpha", { place: "bridge", lanIp: "10.20.30.4", nodeJob: "alpha_node" }), hostSettings("beta")],
    routes: [{ url: "https://example.org", host: "alpha" }, { url: "https://cdn.example.org", host: "edge" }],
    factions: { "my-app": "protocol" },
    lanLabels: { "00:1A:2B:3C:4D:5E": { name: "Fridge", what: "smart_home", host: null, note: "kitchen" }, "00:1a:2b:3c:4d:5f": { name: "", what: null, host: null, note: "" } },
  };
  const ok = validateSettings(good);
  assert.ok(typeof ok === "object", String(ok));
  assert.equal(ok.prometheusUrl, "http://10.0.0.5:9090", "trailing slash dropped");
  assert.deepEqual(Object.keys(ok.lanLabels), ["00:1a:2b:3c:4d:5e"], "MACs lower-cased, empty labels dropped");
  const bad = (over: Record<string, unknown>) => validateSettings({ ...good, ...over });
  assert.match(String(bad({ prometheusUrl: "file:///etc/passwd" })), /only http/);
  assert.match(String(bad({ hosts: [hostSettings("alpha"), hostSettings("alpha")] })), /twice/);
  assert.match(String(bad({ hosts: [hostSettings("alpha", { place: "bridge" }), hostSettings("beta", { place: "bridge" })] })), /two machines/);
  assert.match(String(bad({ hosts: [hostSettings("Bad Id")] })), /not valid/);
  assert.match(String(bad({ routes: [{ url: "https://x.org", host: "nobody" }] })), /no machine/);
  assert.match(String(bad({ lanCidr: "10.0.0.0/8" })), /22 to \/30/);
  for (const lanCidr of ["203.0.113.0/24", "172.15.0.0/24", "172.32.0.0/24", "192.167.0.0/24", "100.63.0.0/22", "100.128.0.0/22", "127.0.0.0/24", "169.254.0.0/24"]) assert.match(String(bad({ lanCidr })), /must be inside/, lanCidr);
  for (const lanCidr of ["", "10.0.0.0/22", "172.16.0.0/24", "172.31.255.0/24", "192.168.1.0/24", "100.64.0.0/22", "100.127.252.0/22"]) assert.equal(typeof bad({ lanCidr }), "object", lanCidr);
  assert.match(String(bad({ hosts: [hostSettings("alpha", { diskMount: "/x; rm -rf" })] })), /not valid/);
});

test("saveSettings needs the current revision and keeps the previous file", () => {
  loadSettings();
  const first = saveSettings({ ...settings(), hosts: [hostSettings("alpha")] });
  assert.ok(first.ok);
  const stale = saveSettings({ ...emptySettings(), rev: 0 });
  assert.equal(stale.ok, false);
  assert.equal(!stale.ok && stale.status, 409);
  const second = saveSettings({ ...settings(), localHost: "alpha" });
  assert.ok(second.ok && second.settings.rev === settings().rev);
  loadSettings();
  assert.equal(settings().localHost, "alpha", "read back from disk");
  assert.equal(factionOf("my-app", "acme/my-app"), "jawa");
  assert.ok(saveSettings({ ...settings(), factions: { "my-app": "hunter" } }).ok);
  assert.equal(factionOf("my-app", "acme/my-app"), "hunter", "your choice before the rules");
});

test("a network saved before it was checked does not stop the start, and is not saved again", (t) => {
  const warn = t.mock.method(console, "warn", () => undefined);
  const path = join(process.env.HOLONET_DATA_DIR!, "settings.json");
  const before = readFileSync(path, "utf8");
  writeFileSync(path, JSON.stringify({ ...settings(), lanCidr: "203.0.113.0/24" }));
  loadSettings();
  assert.equal(settings().lanCidr, "203.0.113.0/24");
  assert.equal(warn.mock.callCount(), 1);
  const again = saveSettings({ ...settings() });
  assert.match(!again.ok ? again.error : "saved", /must be inside/);
  assert.ok(saveSettings({ ...settings(), lanCidr: "" }).ok);
  writeFileSync(path, before);
  loadSettings();
});

test("applyLanSettings: your label wins, machines are matched by LAN address or name", () => {
  const dev = (over: Partial<LanDevice> = {}): LanDevice => ({
    mac: "00:1a:2b:3c:4d:5e", ip: "10.20.30.9", maker: "Espressif", randomMac: false, names: [], kind: "iot", what: "smart_home", brand: "Espressif",
    model: null, host: null, ports: [], services: [], firstSeen: 0, lastSeen: 0, online: true, note: null, labelled: false, ...over,
  });
  const s = { ...emptySettings(), hosts: [hostSettings("alpha", { lanIp: "10.20.30.4" }), hostSettings("beta")] };
  assert.equal(applyLanSettings(dev({ ip: "10.20.30.4" }), s).host, "alpha");
  const beta = applyLanSettings(dev({ names: ["beta.local"] }), s);
  assert.deepEqual([beta.host, beta.kind], ["beta", "server"]);
  const labelled = applyLanSettings(dev(), { ...s, lanLabels: { "00:1a:2b:3c:4d:5e": { name: "Fridge", what: "camera", host: null, note: "kitchen" } } });
  assert.deepEqual([labelled.names[0], labelled.what, labelled.kind, labelled.note, labelled.labelled], ["Fridge", "camera", "camera", "kitchen", true]);
});

test("trimEvents caps CVE count changes too", () => {
  const ev = (kind: HoloEvent["kind"], i: number): HoloEvent => ({ at: i, kind, host: "h", subject: String(i) });
  const out = trimEvents([...Array.from({ length: 140 }, (_, i) => ev("vulns_down", 1000 - i)), ev("host_down", 1)]);
  assert.equal(out.filter((e) => e.kind === "vulns_down").length, 30);
  assert.equal(out.at(-1)?.kind, "host_down");
});

test("digest pairs outages, folds repeats and keeps what is still down first", async () => {
  const { digest, digestWorthy } = await import("../shared/digest.ts");
  const ev = (at: number, kind: HoloEvent["kind"], subject: string, detail?: string): HoloEvent => ({ at, kind, host: "h", subject, detail });
  const d = digest([
    ev(10, "container_down", "db"), ev(20, "container_up", "db"),
    ev(30, "route_down", "web"),
    ev(11, "session_done", "job", "p"), ev(40, "session_done", "job", "p"),
    ev(5, "update_available", "app", "2.0"), ev(12, "container_gone", "app"), ev(13, "container_new", "app", "app:2.0"),
    ev(14, "vulns_up", "x"), ev(15, "vulns_down", "x"),
    ev(16, "alert_firing", "Disk"), ev(17, "alert_resolved", "Disk"),
    ev(18, "host_up", "h"),
  ], 1);
  assert.deepEqual(d.outages.map((o) => [o.kind, o.from, o.to]), [["route", 30, null], ["container", 10, 20], ["host", null, 18]]);
  assert.deepEqual(d.done.map((x) => [x.subject, x.times, x.at]), [["job", 2, 40]]);
  assert.equal(d.updates.length, 0); // it was installed meanwhile
  assert.equal(d.gone.length, 0);
  assert.equal(d.deployed.length, 1);
  assert.deepEqual([d.vulns.better, d.vulns.worse.length], [1, 0]);
  assert.equal(d.alerts[0].resolved, true);
  assert.equal(digestWorthy(d), true);
  assert.equal(digestWorthy(digest([ev(1, "vulns_down", "x")], 0)), false);
});

test("buildHealth: levels by age and expiry, virtual disks left out", async () => {
  const { buildHealth } = await import("../server/health.ts");
  const now = 1_000 * 86400_000;
  const s = (metric: Record<string, string>, v: number) => ({ metric, value: [0, String(v)] as [number, string] });
  const sec = (daysFromNow: number) => now / 1000 + daysFromNow * 86400;
  const items = buildHealth({
    backup: [s({ host: "a" }, sec(-0.5)), s({ host: "b" }, sec(-3))],
    checkOk: [s({ repo: "a", location: "cloud", instance: "n" }, 0)],
    smart: [s({ instance: "vm", disk: "/dev/sda" }, 0), s({ instance: "nas", disk: "/dev/sda", model: "WD" }, 1)],
    smartAvailable: [s({ instance: "vm", disk: "/dev/sda" }, 0)],
    smartAttrs: [s({ instance: "nas", disk: "/dev/sda", name: "current_pending_sector" }, 2)],
    keys: [s({ device: "Laptop" }, sec(10)), s({ device: "Phone" }, sec(-1))],
    certs: [
      s({ instance: "https://x.example/" }, sec(60)),
      s({ instance: "https://a.home.example/health" }, sec(10)),
      s({ instance: "https://b.home.example/" }, sec(10)),
      s({ instance: "https://own.home.example/" }, sec(60)),
    ],
    certInfo: [
      s({ instance: "https://a.home.example/health", fingerprint_sha256: "f1", subjectalternative: "home.example,*.home.example", issuer: "CN=R1,O=Let's Encrypt,C=US" }, 1),
      s({ instance: "https://b.home.example/", fingerprint_sha256: "f1", subjectalternative: "home.example,*.home.example", issuer: "CN=R1,O=Let's Encrypt,C=US" }, 1),
      s({ instance: "https://own.home.example/", fingerprint_sha256: "f2", subjectalternative: "home.example,own.home.example", issuer: "CN=R1" }, 1),
    ],
    reboot: [s({ instance: "a:9100", job: "a" }, 1), s({ instance: "b:9100", job: "b" }, 0), s({ instance: "c:9100", job: "c" }, 1)],
    rebootClear: [s({ instance: "a:9100", job: "a" }, sec(-2)), s({ instance: "b:9100", job: "b" }, sec(0))],
  }, (m) => m.host ?? null, now);
  const level = (id: string) => items.find((i) => i.id === id)?.level;
  assert.equal(level("backup:a"), "ok");
  assert.equal(level("backup:b"), "bad");
  assert.equal(level("check:a · cloud"), "bad");
  assert.equal(level("disk:vm:sda"), undefined);
  assert.equal(level("disk:nas:sda"), "warn");
  assert.equal(level("key:Laptop"), "warn");
  assert.equal(level("key:Phone"), "bad");
  assert.equal(level("cert:https://x.example/"), "ok");
  const shared = items.find((i) => i.id === "cert:f1");
  assert.deepEqual([shared?.subject, shared?.level, shared?.cert], ["*.home.example", "warn", { issuer: "Let's Encrypt", sites: ["a.home.example", "b.home.example"] }]);
  assert.equal(items.find((i) => i.id === "cert:f2")?.subject, "own.home.example");
  assert.equal(items.filter((i) => i.kind === "cert").length, 3);
  const reboots = items.filter((i) => i.kind === "reboot").map((i) => [i.subject, i.level, i.at]);
  assert.deepEqual(reboots, [["a", "warn", now - 2 * 86400_000], ["c", "warn", null], ["b", "ok", null]], "pending since it was last clear, if that is known");
  assert.equal(items[0].level, "bad");
});

test("trends: series on a grid, the disk that fills up first", async () => {
  const { soonestFull, toGrid } = await import("../server/trends.ts");
  assert.deepEqual(toGrid([[100, "0.5"], [120, "NaN"], [130, "0.777"]], 100, 10, 4), [0.5, null, null, 0.78]);
  const day = 86400;
  const f = soonestFull([
    { mount: "/", free: 100 * 1024 ** 3, slope: -(2 * 1024 ** 3) / day },
    { mount: "/data", free: 10 * 1024 ** 3, slope: -(1024 ** 3) / day },
    { mount: "/ok", free: 1, slope: 5 },
    { mount: "/none", free: 1, slope: NaN },
  ]);
  assert.deepEqual(f, { mount: "/data", days: 10, gibPerDay: 1 });
  assert.equal(soonestFull([{ mount: "/", free: 1e15, slope: -1 }]), null);
});

test("GitHub: only well-formed repositories are asked about; states are read", async () => {
  const { prQuery, readPr } = await import("../server/github.ts");
  const pr = (repo: string) => ({ number: 7, url: "u", repo });
  const { query, list } = prQuery([pr("me/app"), pr('x") { evil }/y'), pr("nope")]);
  assert.equal(list.length, 1);
  assert.match(query, /p0: repository\(owner: "me", name: "app"\)/);
  assert.deepEqual(readPr({ state: "OPEN", isDraft: false, statusCheckRollup: { state: "FAILURE" } }), { state: "open", checks: "fail" });
  assert.deepEqual(readPr({ state: "MERGED", statusCheckRollup: null }), { state: "merged", checks: null });
});

test("rcUrl links only real Remote Control ids", async () => {
  const { rcUrl } = await import("../server/sessions.ts");
  assert.equal(rcUrl("session_01AbCdEfGh"), "https://claude.ai/code/session_01AbCdEfGh");
  assert.equal(rcUrl("session_x/../../evil"), null);
  assert.equal(rcUrl(undefined), null);
});

test("LAN clues: signatures, memory of earlier scans, Home Assistant and presence", async () => {
  const { haByMac } = await import("../server/homeassistant.ts");
  const { countPresence, presenceOf } = await import("../server/presence.ts");
  const base = { ip: "10.20.30.9", mac: "00:11:22:33:44:55", maker: null, gateway: false, ports: [] as number[], mdns: undefined, upnp: undefined, netbios: undefined, web: [], ssh: null };
  const mdns = (services: string[], model?: string) => ({ names: new Set<string>(), instances: new Set<string>(), services: new Set(services), txt: new Map(model ? [["model", model]] : []) });
  const ship = [{ port: 80, service: "http", banner: null, web: { status: 200, title: null, server: "SHIP 2.0", redirect: null } }];
  assert.equal(classify({ ...base, maker: "TP-Link Systems Inc.", ports: [80], web: ship }).what, "smart_home");
  assert.equal(classify({ ...base, maker: "TP-Link Systems Inc.", ports: [80] }).what, "network_gear");
  assert.equal(classify({ ...base, netbios: "LAPTOP", mdns: mdns(["_airplay._tcp"], "Mac17,9") }).what, "mac");
  assert.equal(classify({ ...base, mac: "da:00:00:00:00:01", mdns: mdns(["_nearbypresence._tcp"]) }).what, "android");
  assert.equal(tidyName("nearby-presence-nsd-087czrs2"), null);

  const dev = (over: Partial<LanDevice> = {}): LanDevice => ({
    mac: "aa", ip: "10.20.30.9", maker: null, randomMac: false, names: [], kind: "pc", what: "computer", brand: null, note: null, labelled: false,
    model: null, host: null, ports: [], services: [], firstSeen: 0, lastSeen: 0, online: true, ...over,
  });
  const first = mergeLan([], [dev({ names: ["Workbench"], what: "linux", kind: "server", services: ["_x._tcp"] })], 1).devices;
  const [later] = mergeLan(first, [dev()], 2).devices;
  assert.deepEqual([later.what, later.names, later.past?.names, later.past?.services], ["linux", [], ["Workbench"], ["_x._tcp"]]);
  assert.equal(applyLanSettings(later, emptySettings()).names[0], "Workbench");

  // a PC with the Spotify app open is no speaker, whichever scan heard its name
  const spotify = { what: "spotify_speaker", kind: "speaker", services: ["_spotify-connect._tcp"] } as const;
  const kindOf = (list: LanDevice[]) => list.map((d) => [d.what, d.kind]);
  const pc = mergeLan([], [dev({ ...spotify, services: [...spotify.services], names: ["DESKTOP-AB12CD3"] })], 1).devices;
  assert.deepEqual(kindOf(pc), [["windows_pc", "pc"]]);
  assert.deepEqual(kindOf(mergeLan(pc, [dev({ ...spotify, services: [...spotify.services] })], 2).devices), [["windows_pc", "pc"]], "the name was heard before");
  assert.deepEqual(kindOf([hinted({ ...pc[0], ...spotify, services: [] })]), [["windows_pc", "pc"]], "saved as a speaker");
  const intel = mergeLan([], [dev({ ...spotify, services: [...spotify.services], maker: "Intel Corporate" })], 1);
  assert.deepEqual([kindOf(intel.devices), kindOf(intel.fresh)], [[["computer", "pc"]], [["computer", "pc"]]], "the event says the same as the list");
  assert.deepEqual(kindOf(mergeLan([], [dev({ ...spotify, services: [...spotify.services], maker: "Acme Audio", names: ["Kitchen"] })], 1).devices), [["spotify_speaker", "speaker"]]);

  const ha = haByMac(
    [
      { name: "plug", name_by_user: "Fridge", manufacturer: "Acme", model: "P1", area_id: "k", connections: [["mac", "AA"]] },
      { name: "bulb", name_by_user: null, manufacturer: null, model: null, area_id: null, connections: [["zigbee", "bb"]] },
    ],
    [{ area_id: "k", name: "Kitchen" }],
  );
  assert.deepEqual([...ha], [["aa", { name: "Fridge", maker: "Acme", model: "P1", area: "Kitchen" }]]);
  const [named] = withHa([dev({ what: "unknown", kind: "unknown" })], ha);
  assert.deepEqual([named.kind, applyLanSettings(named, emptySettings()).names[0]], ["iot", "Fridge"]);
  assert.equal(withHa([named], null)[0].ha, null, "turned off: forgotten");

  let book = countPresence({}, ["aa", "bb"], new Set(["aa"]), 0);
  book = countPresence(book, ["aa"], new Set(), 0);
  assert.equal(presenceOf(book.aa)?.share, 0.5);
  assert.equal(book.bb, undefined);
});

test("collectHa logs in, lists the registries and matches by MAC; a refused token is an error", async () => {
  const { createServer } = await import("node:http");
  const { createHash } = await import("node:crypto");
  const { writeFileSync, mkdtempSync } = await import("node:fs");
  const { CONFIG } = await import("../server/config.ts");
  const { collectHa } = await import("../server/homeassistant.ts");
  // just enough WebSocket: short text frames
  const server = createServer();
  server.on("upgrade", (req, sock) => {
    const accept = createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (o: unknown) => {
      const b = Buffer.from(JSON.stringify(o));
      const head = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]);
      sock.write(Buffer.concat([head, b]));
    };
    sock.on("error", () => undefined);
    sock.on("data", (buf: Buffer) => {
      for (let p = 0; p + 6 <= buf.length; ) {
        const len = buf[p + 1] & 127;
        const mask = buf.subarray(p + 2, p + 6);
        const body = Buffer.from(buf.subarray(p + 6, p + 6 + len).map((x, i) => x ^ mask[i % 4]));
        if ((buf[p] & 15) === 8) return void sock.end();
        p += 6 + len;
        const m = JSON.parse(body.toString()) as { type: string; id?: number; access_token?: string };
        if (m.type === "auth") send({ type: m.access_token === "good" ? "auth_ok" : "auth_invalid" });
        else if (m.type === "config/area_registry/list") send({ id: m.id, type: "result", success: true, result: [{ area_id: "k", name: "Kitchen" }] });
        else send({ id: m.id, type: "result", success: true, result: [{ name: "Plug", connections: [["mac", "AA:BB"]], area_id: "k" }] });
      }
    });
    send({ type: "auth_required" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const file = `${mkdtempSync("/tmp/holonet-ha-")}/token`;
    const port = (server.address() as { port: number }).port;
    assert.ok(saveSettings({ ...settings(), homeAssistantUrl: `http://127.0.0.1:${port}` }).ok);
    assert.equal(await collectHa(), null, "no token: off");
    CONFIG.haTokenFile = file;
    writeFileSync(file, "good\n");
    assert.deepEqual([...(await collectHa())!], [["aa:bb", { name: "Plug", maker: null, model: null, area: "Kitchen" }]]);
    writeFileSync(file, "bad");
    await assert.rejects(collectHa(), /token rejected/);
  } finally {
    CONFIG.haTokenFile = "";
    server.closeAllConnections();
    server.close();
  }
});
