// holonet server: JSON API, server-sent events, hook intake and the static web client.

import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { timingSafeEqual } from "node:crypto";
import { createGzip, gzipSync } from "node:zlib";
import type { HoloState } from "../shared/types.ts";
import { CONFIG } from "./config.ts";
import { makePatch, stableKey } from "./patch.ts";
import { applyHook, loadHookSessions } from "./sessions.ts";
import { loadSettings, movesToken, saveSettings, settings, validateSettings } from "./settings.ts";
import { notify } from "./telegram.ts";
import { currentSessions, digestSince, loadEvents, loadLan, refreshHealth, refreshInfra, viaGithub, refreshLan, refreshLauncher, refreshPlans, refreshRoutes, refreshSessions, restartPrometheus, restoreHealth, snapshot, snoozeNow } from "./state.ts";
import { refreshPrs, refreshPulls } from "./github.ts";
import { closeJob, jobs, launch, resumeJobs, settleJobs } from "./jobs.ts";
import { mergePull, mergeState, resumeMerges, settleMerges } from "./merge.ts";
import { JobError, launcherReady } from "./launcher.ts";
import { wake } from "./snooze.ts";
import { refreshTrends, trends } from "./trends.ts";
import { VulnError, mark, markRequest, unmark, vulnDetails } from "./vulns.ts";
import { account, accountsExist, addChallenge, addPasskey, audit, confirmChallenge, deviceName, forget, inviteDevice, login, loginChallenge, logout, passkeyHere, passkeyLogin, removePasskey, renewCookie, sourcesConfirmed, whoIs, type Who } from "./auth.ts";
import { backupDb } from "./db.ts";
import type { Site } from "./passkeys.ts";
import { refreshWorktrees } from "./worktrees.ts";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
};
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".svg", ".json"]);
const TICK_MS = 15_000;

const webRoot = resolve(CONFIG.webDir);
const streams = new Map<ServerResponse, IncomingMessage>();
/** What every open stream has been told so far. */
let sent: HoloState | null = null;
let sentKey = "";

const wantsGzip = (req: IncomingMessage) => /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));

function json(req: IncomingMessage, res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  const headers: Record<string, string> = { "Content-Type": "application/json", "Cache-Control": "no-store", Vary: "Accept-Encoding" };
  if (text.length > 1024 && wantsGzip(req)) {
    res.writeHead(status, { ...headers, "Content-Encoding": "gzip" });
    res.end(gzipSync(text));
    return;
  }
  res.writeHead(status, headers);
  res.end(text);
}

/** Sends the open streams what changed, if anything did. */
function push(): void {
  if (!streams.size) return;
  const next = snapshot();
  const key = stableKey(next);
  if (key === sentKey) return;
  const patch = makePatch(sent, next);
  sent = next;
  sentKey = key;
  const message = `event: patch\ndata: ${JSON.stringify(patch)}\n\n`;
  for (const res of streams.keys()) res.write(message);
}

function tick(): void {
  // a session closed elsewhere takes its open pages with it
  for (const [res, req] of streams) if (!whoIs(req)) {
    streams.delete(res);
    res.end();
  }
  if (!streams.size) return;
  const { generatedAt, sources } = snapshot();
  const message = `event: tick\ndata: ${JSON.stringify({ generatedAt, sources })}\n\n`;
  for (const res of streams.keys()) res.write(message);
}

function openStream(req: IncomingMessage, res: ServerResponse): void {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  // Everyone shares one baseline: a new client gets the state the next patch applies to.
  if (!sent || !streams.size) {
    sent = snapshot();
    sentKey = stableKey(sent);
  }
  res.write(`retry: 3000\ndata: ${JSON.stringify(sent)}\n\n`);
  streams.set(res, req);
  req.on("close", () => streams.delete(res));
}

function tokenOk(req: IncomingMessage): boolean {
  if (!CONFIG.hookToken) return false;
  const given = Buffer.from((req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""));
  const want = Buffer.from(CONFIG.hookToken);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** The Host header without port or IPv6 brackets. */
const hostName = (req: IncomingMessage) =>
  String(req.headers.host ?? "")
    .toLowerCase()
    .replace(/^\[([^\]]+)\](:\d+)?$/, "$1")
    .replace(/:\d+$/, "");

/** Names that always reach the server, whatever the settings say (so a bad save cannot lock you out). */
const alwaysAllowed = (name: string) => name === "localhost" || name === "127.0.0.1" || name === CONFIG.listenHost.toLowerCase() || CONFIG.allowedHosts.includes(name);

/**
 * True when the Host header names this server: anything else gets 421, so a
 * web page on another name cannot read the state through DNS rebinding.
 */
function hostAllowed(req: IncomingMessage, names = settings().allowedHosts): boolean {
  const host = hostName(req);
  return alwaysAllowed(host) || names.includes(host);
}

/**
 * Saves come only from holonet's own page: the browser sends an Origin with
 * the same host it is talking to, and a custom header no other site can add
 * without a CORS preflight this server never answers.
 */
function writeAllowed(req: IncomingMessage): boolean {
  if (req.headers["x-holonet-write"] !== "1") return false;
  if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return false;
  try {
    return new URL(String(req.headers.origin)).host.toLowerCase() === String(req.headers.host ?? "").toLowerCase();
  } catch {
    return false;
  }
}

/** The logged-in user, or null after answering 401: nothing is shown without one. */
function reader(req: IncomingMessage, res: ServerResponse): Who | null {
  const who = whoIs(req);
  if (!who) json(req, res, 401, { error: "log in first", login: true });
  return who;
}

/**
 * Changes also need holonet's own page (writeAllowed), and some an
 * owner. Answers the request and returns null when something is missing.
 */
function writer(req: IncomingMessage, res: ServerResponse, ownerOnly = false): Who | null {
  if (!writeAllowed(req)) {
    json(req, res, 403, { error: "only accepted from holonet's own page" });
    return null;
  }
  const who = reader(req, res);
  if (who && ownerOnly && who.role !== "owner") {
    json(req, res, 403, { error: "only an owner can do that" });
    return null;
  }
  return who;
}

/** The page asking, for passkeys: writeAllowed has checked its Origin against the Host. */
const siteOf = (req: IncomingMessage): Site => ({ origin: String(req.headers.origin), rpId: hostName(req) });

/** Passkeys, sessions: everything about your own account except the password. */
async function handleAccount(req: IncomingMessage, res: ServerResponse, url: string): Promise<void> {
  if (!writeAllowed(req)) return json(req, res, 403, { error: "only accepted from holonet's own page" });
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await readBody(req, 16 * 1024));
    if (typeof body !== "object" || body === null) throw new Error("not an object");
  } catch {
    return json(req, res, 400, { error: "bad json" });
  }
  const site = siteOf(req);
  if (url === "/api/passkey/login/options") return json(req, res, 200, loginChallenge(site));
  if (url === "/api/passkey/login") {
    const user = passkeyLogin(body, site, req, res);
    return user ? json(req, res, 200, { user }) : json(req, res, 401, { error: "passkey not accepted" });
  }
  const who = reader(req, res);
  if (!who) return;
  if (url === "/api/passkey/add/options") {
    const options = addChallenge(who.user, body.code, site);
    return options ? json(req, res, 200, options) : json(req, res, 403, { error: "wrong or expired code" });
  }
  if (url === "/api/passkey/add") {
    const ok = addPasskey(who.user, body, site, deviceName(String(req.headers["user-agent"] ?? "")));
    return ok ? json(req, res, 200, account(who, site.rpId)) : json(req, res, 400, { error: "passkey not accepted" });
  }
  if (url === "/api/passkey/confirm/options") {
    const options = confirmChallenge(who, body, site);
    return json(req, res, "error" in options ? 403 : 200, options);
  }
  if (url === "/api/passkey/invite") {
    const invite = inviteDevice(who, body.proof, site);
    return invite ? json(req, res, 200, invite) : json(req, res, 403, { error: "not confirmed" });
  }
  if (url === "/api/passkey/remove") {
    return removePasskey(who, body.passkey, body.proof, site) ? json(req, res, 200, account(who, site.rpId)) : json(req, res, 403, { error: "not confirmed" });
  }
  if (url === "/api/account/forget") {
    forget(who, body);
    return json(req, res, 200, account(who, site.rpId));
  }
  json(req, res, 404, { error: "not found" });
}

/** What the launcher does: tasks for Claude and merges (with a passkey), and closing a session. */
async function handleJobs(req: IncomingMessage, res: ServerResponse, url: string): Promise<void> {
  const who = writer(req, res, true);
  if (!who) return;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await readBody(req, 16 * 1024));
    if (typeof body !== "object" || body === null) throw new Error("not an object");
  } catch {
    return json(req, res, 400, { error: "bad json" });
  }
  try {
    if (url === "/api/jobs") return json(req, res, 200, { job: await launch(who, body, siteOf(req)) });
    if (url === "/api/merge") {
      const done = await mergePull(who, body, siteOf(req));
      push();
      return json(req, res, "checking" in done ? 202 : 200, done);
    }
    if (url === "/api/jobs/close") {
      await closeJob(who, body.id);
      return json(req, res, 200, { jobs: jobs() });
    }
    json(req, res, 404, { error: "not found" });
  } catch (err) {
    if (!(err instanceof JobError)) throw err;
    json(req, res, err.status, { error: err.message });
  }
}

async function handleLogin(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!writeAllowed(req)) return json(req, res, 403, { error: "only accepted from holonet's own page" });
  let body: { user?: unknown; password?: unknown };
  try {
    body = JSON.parse(await readBody(req, 4 * 1024));
  } catch {
    return json(req, res, 400, { error: "bad json" });
  }
  const result = await login(String(body.user ?? ""), String(body.password ?? ""), req, res);
  if (result.ok) return json(req, res, 200, { user: result.user });
  if (result.retryAfter) res.setHeader("Retry-After", String(result.retryAfter));
  json(req, res, result.status, { error: result.error, retryAfter: result.retryAfter });
}

async function handleSettings(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const who = writer(req, res, true);
  if (!who) return;
  const { user } = who;
  let body: unknown;
  try {
    body = JSON.parse(await readBody(req, 256 * 1024));
  } catch {
    return json(req, res, 400, { error: "bad json" });
  }
  // never save a list of names that would shut out the page doing the saving
  const names = (body as { allowedHosts?: unknown })?.allowedHosts;
  if (Array.isArray(names) && !hostAllowed(req, names.map((n) => String(n).toLowerCase().trim()))) {
    return json(req, res, 400, { error: `allowedHosts must keep "${hostName(req)}", the name you are using now` });
  }
  const before = settings();
  // Whoever chooses these addresses gets the tokens sent to them: the session is
  // not enough. What cannot be saved anyway is refused below, without asking.
  const next = validateSettings(body);
  const moves = typeof next !== "string" && next.rev === before.rev && movesToken(next);
  if (moves) {
    const proof = (body as { proof?: unknown }).proof;
    if (!proof) return json(req, res, 403, { error: "changing where a stored token is sent takes a passkey", confirm: true });
    if (!sourcesConfirmed(who, next, proof, siteOf(req))) return json(req, res, 403, { error: "not confirmed" });
  }
  const result = saveSettings(body);
  if (!result.ok) return json(req, res, result.status, { error: result.error, settings: result.settings });
  console.log(`settings saved by ${user}: rev ${result.settings.rev}`);
  audit(user, "settings_saved", { rev: result.settings.rev, changed: (Object.keys(result.settings) as (keyof typeof before)[]).filter((k) => k !== "rev" && JSON.stringify(before[k]) !== JSON.stringify(result.settings[k])) });
  if (moves) notify(`Holonet: ${user} changed the address of Grafana, vulnwatch or Home Assistant, which get stored tokens. If it was not you, change the password and those tokens.`);
  json(req, res, 200, { ok: true, settings: result.settings });
  // refresh what depends on what changed, then tell every open page
  const changed = (k: keyof typeof before) => JSON.stringify(before[k]) !== JSON.stringify(result.settings[k]);
  const jobs: Promise<void>[] = [];
  if (changed("prometheusUrl")) restartPrometheus();
  if (changed("hosts") || changed("prometheusUrl") || changed("grafanaUrl") || changed("extraUnits") || changed("factions")) jobs.push(refreshInfra(), refreshHealth(), refreshTrends());
  if (changed("routes")) jobs.push(refreshRoutes());
  if (changed("localHost")) refreshSessions();
  if (changed("lanCidr")) jobs.push(refreshLan());
  push();
  await Promise.allSettled(jobs);
  push();
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function handleHook(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!tokenOk(req)) return json(req, res, 401, { error: "unauthorized" });
  let body: unknown;
  try {
    body = JSON.parse(await readBody(req, 64 * 1024));
  } catch {
    return json(req, res, 400, { error: "bad json" });
  }
  const error = applyHook(body);
  if (error) return json(req, res, 400, { error });
  refreshSessions();
  push();
  json(req, res, 200, { ok: true });
}

function vulnFailure(req: IncomingMessage, res: ServerResponse, err: unknown): void {
  if (res.headersSent) return void res.destroy();
  if (err instanceof VulnError) return json(req, res, err.status, { error: err.message });
  console.error("vulnwatch call failed:", err);
  json(req, res, 502, { error: "vulnwatch did not answer" });
}

async function handleVulns(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const host = url.searchParams.get("host") ?? "";
  const container = url.searchParams.get("container") ?? "";
  if (!host || !container) return json(req, res, 400, { error: "host and container are required" });
  json(req, res, 200, await vulnDetails(host, container));
}

/** "Not applicable" marks: same protection as settings saves (holonet's own page only). */
async function handleVex(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const user = writer(req, res)?.user;
  if (!user) return;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await readBody(req, 8 * 1024));
  } catch {
    return json(req, res, 400, { error: "bad json" });
  }
  if (req.method === "DELETE") {
    const details = await unmark(String(body.id ?? ""), String(body.host ?? ""), String(body.container ?? ""));
    console.log(`vex statement removed by ${user} for ${details.host}/${details.container}`);
    audit(user, "vex_unmarked", { statement: String(body.id ?? ""), host: details.host, container: details.container });
    return json(req, res, 200, details);
  }
  const request = markRequest(body);
  if (typeof request === "string") return json(req, res, 400, { error: request });
  const details = await mark(request, user);
  console.log(`vex: ${request.vulnerability} in ${request.package} marked not applicable by ${user} for ${request.host}/${request.container} (${request.scope})`);
  audit(user, "vex_marked", { vulnerability: request.vulnerability, package: request.package, host: request.host, container: request.container, scope: request.scope, justification: request.justification, note: request.impact_statement || undefined });
  json(req, res, 200, details);
}

/** Putting off an alert or an update, and taking it back: for owners. */
async function handleSnooze(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const user = writer(req, res, true)?.user;
  if (!user) return;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await readBody(req, 8 * 1024));
    if (typeof body !== "object" || body === null) throw new Error("not an object");
  } catch {
    return json(req, res, 400, { error: "bad json" });
  }
  if (req.method === "DELETE") {
    if (!wake(String(body.key ?? ""))) return json(req, res, 404, { error: "that is not put off" });
    audit(user, "unsnoozed", { key: String(body.key) });
  } else {
    const done = snoozeNow(body, user);
    if (typeof done === "string") return json(req, res, 400, { error: done });
    audit(user, "snoozed", { key: done.key, until: done.until, version: done.version ?? undefined, reason: done.reason || undefined });
  }
  push();
  json(req, res, 200, { ok: true });
}

// Only our own files, never inside another page's frame. The page sets style
// attributes (bar widths, colours), hence the exception for styles. The one for scripts is the visit counter
// that Cloudflare adds to a site behind it (Web Analytics); it reports to this same address.
const CSP = "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function serveStatic(req: IncomingMessage, res: ServerResponse): void {
  let path: string;
  try {
    path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain" }).end("bad url");
    return;
  }
  let file = resolve(join(webRoot, path));
  const rel = relative(webRoot, file);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    res.writeHead(403).end();
    return;
  }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(webRoot, "index.html");
  if (!existsSync(file)) {
    res.writeHead(404, { "Content-Type": "text/plain" }).end("web client not built: run npm run build");
    return;
  }
  const ext = extname(file);
  const immutable = file.startsWith(join(webRoot, "assets") + "/");
  const gzip = COMPRESSIBLE.has(ext) && wantsGzip(req);
  res.writeHead(200, {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": CSP,
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    Vary: "Accept-Encoding",
    ...(gzip ? { "Content-Encoding": "gzip" } : {}),
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = createReadStream(file);
  stream.on("error", () => res.destroy());
  (gzip ? stream.pipe(createGzip()) : stream).pipe(res);
}

function route(req: IncomingMessage, res: ServerResponse): void {
  const url = req.url ?? "/";
  if (req.method === "GET" && url === "/healthz") return json(req, res, 200, { ok: true });
  if (!hostAllowed(req)) {
    res.writeHead(421, { "Content-Type": "text/plain" }).end("unknown host");
    return;
  }
  if (req.method === "GET" && url === "/api/me") {
    const who = whoIs(req);
    if (who) renewCookie(req, res, who);
    return json(req, res, 200, { user: who?.user ?? null, role: who?.role ?? null, accounts: accountsExist(), launcher: who?.role === "owner" && launcherReady() });
  }
  // from here on, reading anything takes a login; static files hold no data
  const reading = (req.method === "GET" || req.method === "HEAD") && url.startsWith("/api/");
  const who = reading ? reader(req, res) : null;
  if (reading && !who) return;
  if (who && url === "/api/account") return json(req, res, 200, account(who, hostName(req)));
  if (who && url === "/api/jobs") return who.role === "owner" ? json(req, res, 200, { ready: launcherReady(), passkey: passkeyHere(who.user, hostName(req)), jobs: jobs() }) : json(req, res, 403, { error: "only an owner can do that" });
  if (who && url.startsWith("/api/merge?")) {
    if (who.role !== "owner") return json(req, res, 403, { error: "only an owner can do that" });
    const state = mergeState(Number(new URL(url, "http://x").searchParams.get("id")));
    return state ? json(req, res, 200, state) : json(req, res, 404, { error: "not found" });
  }
  if (req.method === "GET" && url === "/api/state") return json(req, res, 200, snapshot());
  if (req.method === "GET" && url === "/api/stream") return openStream(req, res);
  if (req.method === "GET" && url === "/api/trends") return json(req, res, 200, trends());
  if (req.method === "GET" && url.startsWith("/api/digest?")) {
    const since = Number(new URL(url, "http://x").searchParams.get("since"));
    if (!Number.isFinite(since) || since <= 0) return json(req, res, 400, { error: "since must be a time in ms" });
    return json(req, res, 200, digestSince(Math.max(since, Date.now() - 14 * 86400_000)));
  }
  if (req.method === "GET" && url === "/api/settings") return json(req, res, 200, settings());
  if (req.method === "POST" && url === "/api/login") {
    handleLogin(req, res).catch((err) => {
      console.error("login failed:", err);
      if (!res.headersSent) json(req, res, 500, { error: "internal" });
    });
    return;
  }
  if (req.method === "POST" && (url.startsWith("/api/passkey/") || url.startsWith("/api/account/"))) {
    handleAccount(req, res, url).catch((err) => {
      console.error("account request failed:", err);
      if (!res.headersSent) json(req, res, 500, { error: "internal" });
    });
    return;
  }
  if (req.method === "POST" && (url === "/api/jobs" || url === "/api/jobs/close" || url === "/api/merge")) {
    handleJobs(req, res, url).catch((err) => {
      console.error("task failed:", err);
      if (!res.headersSent) json(req, res, 500, { error: "internal" });
    });
    return;
  }
  if (req.method === "POST" && url === "/api/logout") {
    if (!writeAllowed(req)) return json(req, res, 403, { error: "only accepted from holonet's own page" });
    logout(req, res);
    return json(req, res, 200, { user: null });
  }
  if (req.method === "PUT" && url === "/api/settings") {
    handleSettings(req, res).catch((err) => {
      console.error("settings save failed:", err);
      if (!res.headersSent) json(req, res, 500, { error: "internal" });
    });
    return;
  }
  if (req.method === "GET" && url.startsWith("/api/vulns?")) {
    handleVulns(req, res, new URL(url, "http://x")).catch((err) => vulnFailure(req, res, err));
    return;
  }
  if ((req.method === "POST" || req.method === "DELETE") && url === "/api/vex") {
    handleVex(req, res).catch((err) => vulnFailure(req, res, err));
    return;
  }
  if ((req.method === "POST" || req.method === "DELETE") && url === "/api/snooze") {
    handleSnooze(req, res).catch((err) => {
      console.error("snooze failed:", err);
      if (!res.headersSent) json(req, res, 500, { error: "internal" });
    });
    return;
  }
  if (req.method === "POST" && url === "/api/hook") {
    handleHook(req, res).catch(() => {
      if (!res.headersSent) json(req, res, 500, { error: "internal" });
      else res.destroy();
    });
    return;
  }
  if (reading) return json(req, res, 404, { error: "not found" });
  if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res);
  res.writeHead(405).end();
}

const server = createServer((req, res) => {
  try {
    route(req, res);
  } catch (err) {
    // One bad request must never take the server down.
    console.error("request failed:", req.method, req.url, err);
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" }).end("internal error");
    else res.destroy();
  }
});

function loop(fn: () => Promise<void> | void, everyMs: number, firstAfterMs = 0): void {
  const run = async () => {
    try {
      await fn();
    } catch (err) {
      console.error("refresh failed:", err);
    } finally {
      push();
      setTimeout(run, everyMs);
    }
  };
  if (firstAfterMs) setTimeout(run, firstAfterMs);
  else void run();
}

function shutdown(signal: string): void {
  // everything is already on disk: every change is appended as it happens
  console.log(`${signal}: closing`);
  for (const res of streams.keys()) res.end();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

loadSettings();
// opens it, and takes in the files of older versions
backupDb();
resumeJobs();
resumeMerges();
setInterval(() => {
  try {
    backupDb();
  } catch (err) {
    console.error("backup of holonet.db failed:", err);
  }
}, 86400_000);
loadEvents();
loadHookSessions();
restoreHealth();
loop(refreshSessions, 3_000);
loop(refreshInfra, CONFIG.refreshMs);
loop(refreshRoutes, CONFIG.routeRefreshMs);
loop(refreshHealth, CONFIG.healthRefreshMs);
loop(refreshTrends, CONFIG.trendsRefreshMs, 3_000);
loop(() => viaGithub("sessions", () => refreshPrs(currentSessions())), CONFIG.prRefreshMs, 5_000);
loop(() => viaGithub("pulls", refreshPulls), CONFIG.pullsRefreshMs, 4_000);
loop(refreshWorktrees, CONFIG.worktreesRefreshMs, 20_000);
loop(settleMerges, CONFIG.settleMs);
loop(settleJobs, CONFIG.settleMs);
loop(refreshLauncher, CONFIG.refreshMs);
loop(refreshPlans, CONFIG.quotasRefreshMs, 6_000);
loadLan();
// the scan is gentle but not free: let the rest settle first
loop(refreshLan, CONFIG.lanRefreshMs, 10_000);
setInterval(tick, TICK_MS);

server.listen(CONFIG.port, CONFIG.listenHost, () => {
  console.log(`holonet listening on http://${CONFIG.listenHost}:${CONFIG.port}`);
  if (!CONFIG.hookToken) console.log("HOLONET_HOOK_TOKEN not set (or still an example): /api/hook rejects every request");
});
