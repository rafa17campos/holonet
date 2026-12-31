// The console (text mode) against a made-up state with one of everything: what
// is in the state has a row, and all of it can be driven from the keyboard.
// Needs the client built and a browser, like browser.test.ts.

import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { Alert, Container, HoloState, HostState, LanDevice, Session, Trends, VulnDetails } from "../shared/types.ts";

const now = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// --- one of everything ------------------------------------------------------------------

const container = (host: string, name: string, over: Partial<Container> = {}): Container => ({
  host, name, image: `acme/${name}`, tag: "1.0", status: "running", faction: "protocol", stack: null, update: null, vulns: null, ...over,
});
const alert = (id: string, host: string | null, over: Partial<Alert> = {}): Alert => ({
  id, name: `Alert ${id}`, host, severity: "warning", level: "warning", state: "Alerting", summary: `summary of ${id}`, since: new Date(now - HOUR).toISOString(), ...over,
});
const machine = (id: string, over: Partial<HostState> = {}): HostState => ({
  id, up: true, cpu: 0.1, mem: 0.2, disk: 0.3, uptimeS: 3 * 86400, gpu: null, tunnelConnections: null, containers: [], containersStale: null, tunnelStale: null, alerts: [], ...over,
});
const session = (key: string, state: Session["state"], over: Partial<Session> = {}): Session => ({
  key, host: "alpha", source: "registry", id: `id-${key}`, name: `task ${key}`, project: "app", kind: "interactive", entrypoint: null, rc: false, state,
  stateSince: now - 10 * MIN, startedAt: now - HOUR, mission: `mission of ${key}`, lastPrompt: `order for ${key}`, message: null, pr: null, version: null, ...over,
});
const device = (n: number, over: Partial<LanDevice> = {}): LanDevice => ({
  mac: `00:00:5e:00:53:0${n}`, ip: `192.0.2.1${n}`, names: [], maker: null, randomMac: false, kind: "pc", what: "computer", brand: null, model: null, host: null, ports: [], services: [],
  firstSeen: now - 60 * DAY, lastSeen: now, online: true, note: null, labelled: false, ...over,
});
const vulns = (critical: number, high: number, fixableCritical = 0) => ({ critical, high, medium: 0, low: 0, fixableCritical, fixableHigh: 0 });
const answered = { ok: true, error: null, at: now };

const full = (): HoloState => ({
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
  ],
  snoozed: [
    { key: "alert:later", kind: "alert", host: "alpha", subject: "Alert later", detail: "put off summary", until: now + DAY, reason: "after the trip", user: "alice", at: now - HOUR },
    { key: "update:alpha/cache", kind: "update", host: "alpha", subject: "cache", detail: "3.0", until: null, reason: "", user: "alice", at: now - HOUR },
  ],
  pulls: [
    { repo: "acme/app", number: 7, title: "Tidy up", url: "https://github.com/acme/app/pull/7", draft: false, author: "alice", updatedAt: now - HOUR, checks: "ok", conflict: false },
    { repo: "acme/lib", number: 9, title: "Later", url: "https://github.com/acme/lib/pull/9", draft: true, author: "bob", updatedAt: now - DAY, checks: null, conflict: false },
  ],
  worktrees: [
    { repo: "app", path: "/work/app-tidy", branch: "tidy", title: "tidy up", session: null, pr: null, mb: 6000, usedAt: now - 9 * DAY, dirty: 0, own: 0, locked: false, spare: true },
    { repo: "app", path: "/work/app-wip", branch: "wip", title: null, session: "s2", pr: null, mb: 200, usedAt: now, dirty: 2, own: 1, locked: false, spare: false },
  ],
  quotas: [
    { tool: "claude", at: now, error: null, limits: [{ scope: null, hours: 5, left: 0.08, resetsAt: now + HOUR }, { scope: null, hours: 168, left: 0.6, resetsAt: now + 3 * DAY }] },
    { tool: "codex", at: null, error: "please log in", limits: [] },
  ],
  sources: {
    prometheus: answered, grafana: answered, sessions: answered, routes: answered, lan: answered,
    github: { ok: false, error: "HTTP 401", at: now - HOUR }, quotas: { ok: true, error: null, at: null, off: true },
  },
});

/**
 * Where the console has each part of the state: a view and the keys its rows
 * must have. A new field of HoloState does not compile until it is said here
 * where to find it; null = not a thing to list.
 */
type Listed = { view: string; keys: string[] }[];
const PLACES: { [K in keyof HoloState]: ((st: HoloState) => Listed) | null } = {
  generatedAt: null,
  settings: null, // its own dialog, the same one from both sides
  hosts: (st) => {
    const all = st.hosts.flatMap((h) => h.containers);
    const keys = (list: Container[]) => list.map((c) => `c:${c.host}/${c.name}`);
    return [
      { view: "machines", keys: st.hosts.map((h) => `h:${h.id}`) },
      { view: "containers", keys: keys(all) },
      { view: "updates", keys: keys(all.filter((c) => c.update)) },
      { view: "cves", keys: keys(all.filter((c) => c.vulns)) },
      { view: "alerts", keys: st.hosts.flatMap((h) => h.alerts).map((a) => `alert:${a.id}`) },
    ];
  },
  sessions: (st) => [{ view: "sessions", keys: st.sessions.map((s) => `s:${s.key}`) }],
  routes: (st) => [{ view: "sites", keys: st.routes.map((r) => `r:${r.url}`) }],
  events: (st) => [{ view: "log", keys: st.events.map((e) => `e:${e.at}:${e.kind}:${e.host}:${e.subject}`) }],
  strayAlerts: (st) => [{ view: "alerts", keys: st.strayAlerts.map((a) => `alert:${a.id}`) }],
  lan: (st) => [{ view: "lan", keys: st.lan.map((d) => `l:${d.mac}`) }],
  health: (st) => [{ view: "health", keys: st.health.map((i) => `health:${i.id}`) }],
  snoozed: (st) => [
    { view: "alerts", keys: st.snoozed.filter((s) => s.kind === "alert").map((s) => `put:${s.key}`) },
    { view: "updates", keys: st.snoozed.filter((s) => s.kind === "update").map((s) => `put:${s.key}`) },
  ],
  pulls: (st) => [{ view: "pulls", keys: st.pulls.map((p) => `pr:${p.url}`) }],
  worktrees: (st) => [{ view: "worktrees", keys: st.worktrees.map((w) => `wt:${w.path}`) }],
  quotas: (st) => [{ view: "quotas", keys: st.quotas.flatMap((q) => (q.limits.length ? q.limits.map((l) => `q:${q.tool}:${l.scope}:${l.hours}`) : [`q:${q.tool}`])) }],
  sources: (st) => [{ view: "sources", keys: Object.keys(st.sources).map((k) => `src:${k}`) }],
};

// --- a server that says only that ----------------------------------------------------------

const trends: Trends = { at: now, stepS: 3600, hosts: { alpha: { cpu: [0.1, 0.9, 0.3], mem: [0.2, 0.2, 0.2], disk: [0.3, 0.3, 0.3], forecast: { mount: "/", days: 9, gibPerDay: 2 } } } };
const finding = { id: "CVE-2099-0001", pkg: "libacme", installed: "1.0", fixed: "1.1", severity: "CRITICAL", title: "A made-up flaw" };
const details: VulnDetails = { host: "alpha", container: "web", tag: "1.0", scannedAt: new Date(now - 3 * DAY).toISOString(), findings: [finding], assessed: [], canMark: true };
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp", ".json": "application/json" };

let state = full();
const streams = new Set<ServerResponse>();
/** What the page asked to change. */
let written: { method: string; url: string; body: unknown }[] = [];

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url!, "http://x");
  const json = (body: unknown) => res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  if (req.method !== "GET") {
    let body = "";
    for await (const chunk of req) body += chunk;
    written.push({ method: req.method!, url: pathname, body: body ? JSON.parse(body) : null });
    return json({});
  }
  if (pathname === "/api/me") return json({ user: "alice", role: "owner", accounts: true, launcher: true });
  if (pathname === "/api/trends") return json(trends);
  if (pathname === "/api/vulns") return json(details);
  if (pathname === "/api/jobs") return json({ jobs: [], passkey: { address: "localhost", usable: true, elsewhere: [] }, ready: true });
  if (pathname === "/api/stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream" }).write(`data: ${JSON.stringify(state)}\n\n`);
    streams.add(res);
    return res.on("close", () => streams.delete(res));
  }
  const file = join("web/dist", pathname === "/" ? "index.html" : pathname);
  if (pathname.startsWith("/api/") || !existsSync(file)) return res.writeHead(404).end("{}");
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
});

/** New data for the open page. */
function push(change: (st: HoloState) => void): void {
  change(state);
  for (const s of streams) s.write(`data: ${JSON.stringify(state)}\n\n`);
}

// --- the page --------------------------------------------------------------------------------

let browser: Browser;
let context: BrowserContext;
let page: Page;
let url: string;
const errors: string[] = [];

before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  url = `http://localhost:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server.closeAllConnections();
  server.close();
});
afterEach(async () => {
  await context.close();
  const thrown = errors.splice(0);
  assert.equal(thrown.join("\n"), "", "errors in the page");
});
beforeEach(async () => {
  state = full();
  written = [];
  context = await browser.newContext({ locale: "en-US", viewport: { width: 1600, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  await context.addInitScript(() => {
    if (localStorage.getItem("holonet.view") === null) localStorage.setItem("holonet.view", "text");
    localStorage.setItem("holonet.legendSeen", "1");
  });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.locator(".cx-list [data-i]").first().waitFor();
});

const card = () => page.locator(".panel .detail");
const at = () => page.locator('.cx-list [aria-selected="true"]');
const names = () => page.locator(".cx-list tbody tr td:first-child").allInnerTexts();
const press = async (...keys: string[]) => {
  for (const k of keys) await page.keyboard.press(k);
};
/** A command, as somebody would type it. */
const run = async (text: string) => {
  await press(":");
  await page.keyboard.type(text);
  await press("Enter");
};
const filter = async (text: string) => {
  await press("/");
  await page.keyboard.press("Control+a");
  await page.keyboard.type(text);
  await press("Enter");
};
const inList = () => page.evaluate(() => document.activeElement?.classList.contains("cx-list") ?? false);
const view = () => page.locator(".cx-nav [aria-current]").getAttribute("data-view");
const said = (text: string | RegExp) => page.locator(".cx-msg.flash", { hasText: text }).waitFor();

test("everything in the state has its row in the console", async () => {
  for (const [field, places] of Object.entries(PLACES) as [string, ((st: HoloState) => Listed) | null][]) {
    for (const { view: id, keys } of places ? places(state) : []) {
      assert.ok(keys.length, `the made-up state has no ${field} for ${id}`);
      await run(id);
      assert.equal(await view(), id);
      const shown = await page.locator(".cx-list [data-i]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.key));
      for (const key of keys) assert.ok(shown.includes(key), `${field}: ${key} is not in ${id}: ${shown.join(", ")}`);
    }
  }
});

test("the card of every row opens, and is the one of the map where there is one", async () => {
  for (const id of ["sessions", "containers", "machines", "alerts", "cves", "updates", "sites", "lan", "log", "health", "pulls", "worktrees", "quotas", "sources"]) {
    await run(id);
    await press("g", "Enter");
    const rows = await page.locator(".cx-list [data-i]").count();
    for (let i = 0; i < rows; i++) {
      await page.locator(`#cx-r${i}`).click();
      assert.ok((await card().locator("h2").first().innerText()).trim(), `${id}, row ${i}: a card without a title`);
    }
    await press("Escape");
    assert.equal(await card().isVisible(), false);
  }
  await run("containers web");
  await press("Enter");
  await card().getByText(finding.id).waitFor(); // it comes a moment later
  const here = await card().innerHTML();
  await press("m");
  await page.locator(".btn.view", { hasText: "Console" }).waitFor();
  await page.keyboard.press("Control+k");
  await page.locator(".search input").fill("web");
  await page.locator(".search [role=option]", { hasText: "alpha" }).first().click();
  await card().getByText(finding.id).waitFor();
  assert.equal(await card().innerHTML(), here, "the same card on both sides");
});

test("the overview says what needs doing, one by one", async () => {
  const lines = (await page.locator(".cx-box.b-now .cx-line").allInnerTexts()).join("\n");
  for (const what of [/task s1.*may I delete it/s, /gamma/, /gone\.example\.com/, /Alert stray/, /Alert disk/, /cron/, /web.*Update to 2\.0/s, /nightly/, /alpha.*9 d/s, /app #7/, /Claude · 5 h: 92% used/, /5\.9 GB/, /192\.0\.2\.12/, /GitHub/]) assert.match(lines, what);
  assert.doesNotMatch(lines, /Alert note|Alert soon|Alert later|cache/, "what does not press is in its own view");
  // a line with nothing behind it on the map leads to its view
  await page.locator(".b-now .cx-line", { hasText: "5.9 GB" }).click();
  assert.equal(await view(), "worktrees");
});

test("moving: rows, ends, views by number and by the sides, and back", async () => {
  await press("2");
  assert.equal(await view(), "sessions");
  assert.match(await at().innerText(), /task s1/, "who waits goes first");
  await press("j", "ArrowDown");
  assert.match(await at().innerText(), /task s3/);
  await press("G");
  assert.match(await at().innerText(), /task s5/);
  await press("j");
  assert.match(await at().innerText(), /task s5/, "it does not go round");
  await press("g", "k");
  assert.match(await at().innerText(), /task s1/);
  await press("l");
  assert.equal(await view(), "containers");
  await press("ArrowLeft", "h");
  assert.equal(await view(), "home");
  await press("Escape", "Escape");
  assert.equal(await view(), "containers", "back the way it came");
  await press("0");
  assert.equal(await view(), "log");
  // the place in each view is kept, also when loading again
  await press("2", "G", "3", "2");
  assert.match(await at().innerText(), /task s5/);
  await page.reload();
  await page.locator(".cx-list tbody tr").first().waitFor();
  assert.equal(await view(), "sessions");
});

test("filtering: words, columns, figures, and Esc to take it away", async () => {
  await press("3", "/");
  await page.keyboard.type("we");
  assert.deepEqual(await names().then((x) => x.map((n) => n.split("\n")[0].trim())), ["web", "web"], "while typing");
  await page.keyboard.type("b host:al");
  assert.equal(await page.locator(".cx-suggest li").first().innerText().then((x) => x.replace(/\s+/g, " ")), "alpha 4", "the values of the column");
  await press("Tab");
  assert.equal(await page.locator(".cx-prompt input").inputValue(), "web host:alpha ");
  await press("Enter");
  assert.ok(await inList());
  assert.match(await page.locator(".cx-count").innerText(), /1\/1 of 5/);
  await press("Escape");
  assert.equal(await page.locator(".cx-list tbody tr").count(), 5);

  await press("4");
  await filter("cpu>50");
  assert.equal((await names()).join().trim(), "alpha");
  await press("2");
  await filter("-state:ended since<1h");
  assert.equal(await page.locator(".cx-list tbody tr").count(), 4);
  await filter("no such thing");
  await page.locator(".cx-empty", { hasText: "Esc" }).waitFor();
  await press("Escape");
  assert.equal(await page.locator(".cx-list tbody tr").count(), 5);
  // each view has its own
  await filter("s3");
  await press("3");
  assert.equal(await page.locator(".cx-list tbody tr").count(), 5);
  await press("2");
  assert.equal(await page.locator(".cx-list tbody tr").count(), 1);
});

test("the prompt: anything by its name, a view with a filter, what was typed before, and what does not exist", async () => {
  await page.keyboard.press("Control+k");
  await page.keyboard.type("print");
  await press("Enter");
  assert.equal(await view(), "lan");
  await card().locator("h2", { hasText: "printer" }).waitFor();
  // no other name of a view gets in the way of what is called like that
  push((st) => st.hosts[1].containers.push(container("beta", "grafana")));
  await press("3");
  await page.locator('.cx-list [data-key="c:beta/grafana"]').waitFor();
  await run("grafana");
  await card().locator("h2", { hasText: "grafana" }).waitFor();
  await run("containers db");
  assert.equal(await view(), "containers");
  assert.equal((await names()).join().trim(), "db");
  await card().locator("h2", { hasText: "db" }).waitFor(); // the card came along
  await press("Escape", ":", "ArrowUp");
  const input = page.locator(".cx-prompt input");
  assert.equal(await input.inputValue(), "containers db");
  await press("ArrowUp", "ArrowUp");
  assert.equal(await input.inputValue(), "print");
  await press("ArrowDown", "ArrowDown", "ArrowDown");
  assert.equal(await input.inputValue(), "");
  await page.keyboard.type("zzzz");
  await press("Enter");
  await said("zzzz");
  await press("Escape");
  assert.ok(await inList());

  await run("sort name desc");
  await run("theme amber");
  assert.equal(await page.evaluate(() => document.body.dataset.cxTheme), "amber");
  await run("crt");
  await page.reload();
  await page.locator(".cx-list tbody tr").first().waitFor();
  assert.deepEqual(await page.evaluate(() => [document.body.dataset.cxTheme, document.body.classList.contains("cx-crt")]), ["amber", false], "remembered");
});

test("sorting: by column, the other way round, and back to its own order", async () => {
  await press("4");
  const machines = async () => (await names()).map((x) => x.trim());
  await run("sort cpu");
  assert.deepEqual(await machines(), ["beta", "alpha", "gamma"], "what has no figure goes last");
  await press("S");
  assert.deepEqual(await machines(), ["alpha", "beta", "gamma"]);
  await page.locator("th[data-sort=name]").click();
  assert.deepEqual(await machines(), ["alpha", "beta", "gamma"]);
  await page.locator("th[data-sort=name]").click();
  assert.deepEqual(await machines(), ["gamma", "beta", "alpha"]);
  await page.locator("th[data-sort=name]").click();
  assert.equal(await page.locator("th[aria-sort]").count(), 0);
});

test("the card: it follows the cursor, the keyboard goes in and out, and Esc undoes one thing at a time", async () => {
  await press("3");
  await filter("host:alpha");
  await press("Enter");
  const first = await card().locator("h2").first().innerText();
  await press("j");
  await page.waitForFunction((was) => document.querySelector(".panel .detail h2")?.textContent?.trim() !== was.trim(), first);
  assert.ok(await inList());
  await press("Enter");
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest(".panel .detail")), "a second Enter goes in");
  await press("Escape");
  assert.ok(await inList());
  assert.ok(await card().isVisible());
  await press("Escape");
  assert.equal(await card().isVisible(), false);
  assert.equal(await page.locator(".cx-filter").count(), 1, "the filter is still there");
  await press("Escape");
  assert.equal(await page.locator(".cx-filter").count(), 0);
  assert.equal(await view(), "containers");
  await press("Escape");
  assert.equal(await view(), "home");
  // closed with the mouse, the keyboard is still in the list
  await press("3", "Enter");
  await card().locator(".close").click();
  assert.ok(await inList());
});

test("new data moves neither the cursor nor the keyboard, and what goes away is not left under it", async () => {
  await press("2", "j", "Enter");
  await card().locator("h2", { hasText: "task s2" }).waitFor();
  await press("Enter");
  const focused = () => page.evaluate(() => document.activeElement?.outerHTML);
  const was = await focused();
  push((st) => {
    st.sessions.unshift(session("s0", "waiting", { stateSince: now }));
    st.sessions.find((s) => s.key === "s2")!.lastPrompt = "another order";
  });
  await card().getByText("another order").first().waitFor();
  assert.equal(await focused(), was, "in the card");
  assert.match(await at().innerText(), /task s2/, "the cursor goes with its row");
  await press("Escape");
  push((st) => (st.sessions = st.sessions.filter((s) => s.key !== "s2")));
  await page.locator(".cx-list tbody tr", { hasText: "task s2" }).waitFor({ state: "detached" });
  assert.equal(await at().count(), 1);
  assert.ok(await inList());
});

test("what can be done with a row: open, copy, put off, bring back, hand to Claude, mark a CVE", async () => {
  await context.route("https://claude.ai/**", (r) => r.fulfill({ body: "ok" }));
  await press("2");
  const [opened] = await Promise.all([context.waitForEvent("page"), press("o")]);
  assert.equal(opened.url(), "https://claude.ai/code/s1");
  await opened.close();
  await page.bringToFront();
  await press("y");
  await said("claude --resume id-s1");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "claude --resume id-s1");
  await press("e");
  await page.locator(".cx-msg.flash.warn").waitFor();

  await run("alerts disk");
  await press("z");
  const dialog = page.locator(".legend.jobs-dlg:not([hidden])");
  await dialog.locator("select").selectOption("1d");
  await press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await view(), "alerts", "that Esc was for the dialog");
  await press("z");
  await dialog.locator("[data-save]").click();
  await dialog.waitFor({ state: "hidden" });
  await run("alerts later");
  await press("z");
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>(".cx-list .on [data-wake]")?.disabled);
  assert.deepEqual(written.map((w) => [w.method, w.url, (w.body as { key: string }).key]), [["POST", "/api/snooze", "alert:disk"], ["DELETE", "/api/snooze", "alert:later"]]);

  await run("alerts disk");
  await press("t");
  await dialog.locator("[data-launch]").waitFor();
  await press("Escape");
  await press("Escape", "Escape");
  await run("cves web");
  await press("x");
  await page.waitForFunction(() => (document.activeElement as HTMLElement).dataset.vexOpen !== undefined);
});

test("a half-written form keeps its place unless told otherwise", async () => {
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (d) => (asked.push(d.message()), answer ? d.accept() : d.dismiss()));
  await press("9");
  await filter("192.0.2.12");
  await press("Enter", "e");
  const field = card().locator('[data-path$="|name"]');
  await field.fill("Laptop");
  await page.locator('.cx-nav [data-view="log"]').click();
  assert.equal(await view(), "lan");
  assert.equal(await field.inputValue(), "Laptop");
  answer = true;
  await page.locator('.cx-nav [data-view="log"]').click();
  assert.equal(await view(), "log");
  assert.equal(asked.length, 2);
  // typing in a field is not giving orders to the console
  await press("9", "Enter", "e");
  await field.fill("");
  await field.pressSequentially("j2m/:?");
  assert.equal(await field.inputValue(), "j2m/:?");
  assert.equal(await view(), "lan");
});

test("the header leads to the console, and its dialogs open and close from the keyboard", async () => {
  const go = async (chip: string, to: string) => {
    await page.locator(".strip .chip", { hasText: chip }).click();
    assert.equal(await view(), to, chip);
    assert.equal(await page.locator("body.textmode").count(), 1);
  };
  await go("1 stopped", "containers");
  await go("with a CVE", "cves");
  await go("92% used", "quotas");
  await go("5.9 GB", "worktrees");
  await go("GitHub", "sources");
  await go("needs you: task s1", "sessions");
  await card().locator("h2", { hasText: "task s1" }).waitFor();
  await press("Escape", "?");
  const help = page.locator(".cx-help-card");
  await help.waitFor();
  await press("j", "Escape");
  await help.waitFor({ state: "hidden" });
  assert.match(await at().innerText(), /task s1/, "keys are for the dialog while it is open");
  assert.ok(await inList());
  await run("settings");
  await page.locator(".settings-dlg:not([hidden])").waitFor();
  await press("Escape");
  await page.locator(".settings-dlg").waitFor({ state: "hidden" });
  await run("lang");
  await page.locator(".cx-head h2", { hasText: "Sesiones" }).waitFor();
  await run("contenedores db");
  assert.equal(await view(), "containers");
  await run("mapa");
  await page.locator(".cx").waitFor({ state: "hidden" });
  assert.ok(await page.locator("#map").isVisible());
});

test("nothing is cut off sideways, with the card and without it, down to a small window", async () => {
  const wide: string[] = [];
  for (const width of [1920, 1366, 1100, 900]) {
    await page.setViewportSize({ width, height: 768 });
    for (const id of ["home", "sessions", "containers", "machines", "alerts", "cves", "updates", "sites", "lan", "log", "health", "pulls", "worktrees", "quotas", "sources"]) {
      await run(id);
      for (const open of [false, true]) {
        if (open) await press("G", "Enter");
        const over = await page.locator(".cx-list").evaluate((el) => el.scrollWidth - el.clientWidth);
        if (over > 0) wide.push(`${id} at ${width}${open ? " with the card" : ""}: ${over} px`);
        if (open && (await card().isVisible())) await press("Escape", "Escape");
      }
    }
  }
  assert.deepEqual(wide, []);
});
