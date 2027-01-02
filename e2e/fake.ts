// A made-up state with one of everything and a server that says only that, for
// the tests of what the page shows (console.test.ts, phone.test.ts).

import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import type { Alert, Container, HoloState, HostState, LanDevice, Session, Trends, VulnDetails } from "../shared/types.ts";

export const now = Date.now();
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

// --- one of everything ------------------------------------------------------------------

export const container = (host: string, name: string, over: Partial<Container> = {}): Container => ({
  host, name, image: `acme/${name}`, tag: "1.0", status: "running", faction: "protocol", stack: null, update: null, vulns: null, ...over,
});
const alert = (id: string, host: string | null, over: Partial<Alert> = {}): Alert => ({
  id, name: `Alert ${id}`, host, severity: "warning", level: "warning", state: "Alerting", summary: `summary of ${id}`, since: new Date(now - HOUR).toISOString(), ...over,
});
const machine = (id: string, over: Partial<HostState> = {}): HostState => ({
  id, up: true, cpu: 0.1, mem: 0.2, disk: 0.3, uptimeS: 3 * 86400, gpu: null, tunnelConnections: null, containers: [], containersStale: null, tunnelStale: null, alerts: [], ...over,
});
export const session = (key: string, state: Session["state"], over: Partial<Session> = {}): Session => ({
  key, host: "alpha", source: "registry", id: `id-${key}`, name: `task ${key}`, project: "app", kind: "interactive", entrypoint: null, rc: false, state,
  stateSince: now - 10 * MIN, startedAt: now - HOUR, mission: `mission of ${key}`, lastPrompt: `order for ${key}`, message: null, pr: null, version: null, ...over,
});
const device = (n: number, over: Partial<LanDevice> = {}): LanDevice => ({
  mac: `00:00:5e:00:53:0${n}`, ip: `192.0.2.1${n}`, names: [], maker: null, randomMac: false, kind: "pc", what: "computer", brand: null, model: null, host: null, ports: [], services: [],
  firstSeen: now - 60 * DAY, lastSeen: now, online: true, note: null, labelled: false, ...over,
});
const vulns = (critical: number, high: number, fixableCritical = 0) => ({ critical, high, medium: 0, low: 0, fixableCritical, fixableHigh: 0 });
const answered = { ok: true, error: null, at: now };

export const full = (): HoloState => ({
  generatedAt: now,
  hosts: [
    machine("alpha", {
      cpu: 0.62, tunnelConnections: 4,
      containers: [
        container("alpha", "web", { update: { tag: "2.0", kind: "major" }, vulns: vulns(1, 3, 1) }),
        container("alpha", "db", { faction: "astromech", vulns: vulns(0, 2) }),
        container("alpha", "cron", { status: "exited" }),
        container("alpha", "cache", { updateSnoozed: true }),
      ],
      alerts: [alert("disk", "alpha"), alert("note", "alpha", { level: "info", severity: "info" }), alert("soon", "alpha", { state: "Pending" })],
    }),
    machine("beta", { cpu: 0.05, gpu: { load: 0.4, tempC: 51 }, containers: [container("beta", "web")] }),
    machine("gamma", { up: false, cpu: null, mem: null, disk: null, uptimeS: null }),
  ],
  sessions: [
    session("s1", "waiting", { message: "may I delete it?", rc: true, rcUrl: "https://claude.ai/code/s1" }),
    session("s2", "busy", { pr: { number: 5, url: "https://github.com/acme/app/pull/5", repo: "acme/app", state: "open", checks: "ok" } }),
    session("s3", "idle"), session("s4", "offline"), session("s5", "ended"),
  ],
  routes: [
    { url: "https://app.example.com", host: "alpha", ok: true, blocked: false, status: 200, ms: 120, error: null, checkedAt: now },
    { url: "https://gone.example.com", host: "edge", ok: false, blocked: false, status: 502, ms: 40, error: null, checkedAt: now },
  ],
  events: [
    { at: now - 5 * MIN, kind: "session_done", host: "alpha", subject: "task s3" },
    { at: now - 2 * HOUR, kind: "container_down", host: "alpha", subject: "cron", detail: "exited" },
    { at: now - 5 * HOUR, kind: "host_down", host: "gamma", subject: "gamma" },
  ],
  strayAlerts: [alert("stray", null, { level: "critical", severity: "critical" })],
  lan: [
    device(1, { names: ["Workbench"], host: "alpha", ports: [{ port: 8080, service: "http", web: { status: 200, title: "Panel", server: null, redirect: null }, banner: null }] }),
    device(2, { firstSeen: now - HOUR }),
    device(3, { names: ["printer"], kind: "printer", what: "printer", online: false, lastSeen: now - 3 * DAY }),
  ],
  settings: {
    rev: 1, prometheusUrl: "", grafanaUrl: "", vulnwatchUrl: "http://192.0.2.9", homeAssistantUrl: "", localHost: "alpha", allowedHosts: [], lanCidr: "192.0.2.0/24",
    hosts: ["alpha", "beta", "gamma"].map((id) => ({ id, role: { es: "servidor", en: "server" }, place: null, lanIp: null, nodeJob: id, winJob: null, ohmJob: null, wudWatcher: id, diskMount: null, memNormal: null })),
    routes: [], extraUnits: [], factions: {}, lanLabels: {},
  },
  health: [
    { id: "b1", kind: "backup", host: "beta", subject: "nightly", level: "bad", at: now - 9 * DAY },
    { id: "c1", kind: "cert", host: null, subject: "*.example.com", level: "ok", at: now + 60 * DAY, cert: { issuer: "Acme CA", sites: ["app.example.com"] } },
    { id: "d1", kind: "disk", host: "gamma", subject: "sdq", level: "warn", at: null, goneSince: now - 3 * HOUR, disk: { failing: false, reallocated: 0, pending: 0, years: 2 } },
    { id: "r1", kind: "reboot", host: "alpha", subject: "alpha", level: "warn", at: now - 2 * DAY },
  ],
  snoozed: [
    { key: "alert:later", kind: "alert", host: "alpha", subject: "Alert later", detail: "put off summary", until: now + DAY, reason: "after the trip", user: "alice", at: now - HOUR },
    { key: "update:alpha/cache", kind: "update", host: "alpha", subject: "cache", detail: "3.0", until: null, reason: "", user: "alice", at: now - HOUR },
  ],
  pulls: [
    { repo: "acme/app", number: 7, title: "Tidy up", url: "https://github.com/acme/app/pull/7", draft: false, author: "alice", fork: false, updatedAt: now - HOUR, checks: "ok", conflict: false, head: "7".repeat(40), base: "main", autoDelete: false, merge: "deploys" },
    { repo: "acme/lib", number: 9, title: "Later", url: "https://github.com/acme/lib/pull/9", draft: true, author: "bob", fork: true, updatedAt: now - DAY, checks: null, conflict: false, head: "9".repeat(40), base: "main", autoDelete: true, merge: "merges" },
  ],
  worktrees: [
    { repo: "app", path: "/work/app-tidy", branch: "tidy", title: "tidy up", session: null, pr: null, mb: 6000, usedAt: now - 9 * DAY, dirty: 0, own: 0, locked: false, spare: true },
    { repo: "app", path: "/work/app-wip", branch: "wip", title: null, session: "s2", pr: null, prUnknown: true, mb: 200, usedAt: now, dirty: 2, own: 1, locked: false, spare: false },
  ],
  quotas: [
    { tool: "claude", at: now, error: null, limits: [{ scope: null, hours: 5, left: 0.08, resetsAt: now + HOUR }, { scope: null, hours: 168, left: 0.6, resetsAt: now + 3 * DAY }] },
    { tool: "codex", at: null, error: "please log in", limits: [] },
  ],
  sources: {
    prometheus: answered, grafana: answered, sessions: answered, routes: answered, lan: answered,
    github: { ok: false, error: "HTTP 401", at: now - HOUR }, quotas: { ok: true, error: null, at: null, off: true }, launcher: answered,
  },
});

// --- a server that says only that ----------------------------------------------------------

const trends: Trends = { at: now, stepS: 3600, hosts: { alpha: { cpu: [0.1, 0.9, 0.3], mem: [0.2, 0.2, 0.2], disk: [0.3, 0.3, 0.3], forecast: { mount: "/", days: 9, gibPerDay: 2 }, forecastAt: now - 3 * HOUR }, beta: { cpu: [0.1, 0.1, 0.1], mem: [0.2, 0.2, 0.2], disk: [null, null, null], forecast: null, forecastAt: null } } };
export const finding = { id: "CVE-2099-0001", pkg: "libacme", installed: "1.0", fixed: "1.1", severity: "CRITICAL", title: "A made-up flaw" };
const details: VulnDetails = { host: "alpha", container: "web", tag: "1.0", scannedAt: new Date(now - 3 * DAY).toISOString(), findings: [finding], assessed: [], canMark: true };
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp", ".json": "application/json" };

/** What the page is told, and what it asked to change. */
export const fake = { state: full(), written: [] as { method: string; url: string; body: unknown }[], digest: null as ((since: number) => unknown) | null };
const streams = new Set<ServerResponse>();
/** In front of the name of the files of the page: another one is another version. */
let release = "";

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url!, "http://x");
  const json = (body: unknown) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  if (req.method !== "GET") {
    let body = "";
    for await (const chunk of req) body += chunk;
    fake.written.push({ method: req.method!, url: pathname, body: body ? JSON.parse(body) : null });
    return json({});
  }
  if (pathname === "/api/me") return json({ user: "alice", role: "owner", accounts: true, launcher: true });
  if (pathname === "/api/trends") return json(trends);
  if (pathname === "/api/vulns") return json(details);
  if (pathname === "/api/jobs") return json({ jobs: [], passkey: { address: "localhost", usable: true, elsewhere: [] }, ready: true });
  if (pathname === "/api/stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream" }).write(`data: ${JSON.stringify(fake.state)}\n\n`);
    streams.add(res);
    return res.on("close", () => streams.delete(res));
  }
  if (pathname === "/api/digest" && fake.digest) return json(fake.digest(Number(new URL(req.url!, "http://x").searchParams.get("since"))));
  const file = join("web/dist", pathname === "/" ? "index.html" : release ? pathname.replace(`/assets/${release}`, "/assets/") : pathname);
  if (pathname.startsWith("/api/") || !existsSync(file)) return res.writeHead(404).end("{}");
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }).end(pathname === "/" ? readFileSync(file, "utf8").replaceAll("./assets/", `./assets/${release}`) : readFileSync(file));
});

/** New data for the open page. */
export function push(change: (st: HoloState) => void): void {
  change(fake.state);
  for (const s of streams) s.write(`data: ${JSON.stringify(fake.state)}\n\n`);
}

/** A new version is deployed: the server goes away and comes back with other files. */
export function deploy(name: string): void {
  release = name;
  for (const s of streams) s.end();
}

/** Everything as it was before the last test. */
export function reset(): void {
  fake.state = full();
  fake.written = [];
  fake.digest = null;
  release = "";
}

/** Starts it, and says where it is. */
export async function listen(): Promise<string> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

export function close(): void {
  server.closeAllConnections();
  server.close();
}
