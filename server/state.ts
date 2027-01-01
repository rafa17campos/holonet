// Assembles the full state from every source, keeps the last good value of a
// source that fails, and derives a log of events by diffing consecutive states.

import { Journal, takeLegacy } from "./journal.ts";
import { join } from "node:path";
import type { Digest } from "../shared/digest.ts";
import type { HealthItem, HoloEvent, HoloState, HostState, LanDevice, LanHa, Route, Session, SourceStatus } from "../shared/types.ts";
import { trimEvents } from "../shared/events.ts";
import { OUTAGE, digest } from "../shared/digest.ts";
import { CONFIG } from "./config.ts";
import { collectAlerts, collectInfra, grafanaOn } from "./infra.ts";
import { LAN_FORGET_MS, LAN_RESAVE_MS, applyLanSettings, hinted, lanKey, mergeLan, pastOf, scanLan, sortLan, withHa } from "./lan.ts";
import { collectHa } from "./homeassistant.ts";
import { countPresence, presenceOf, readPresence, writePresence } from "./presence.ts";
import type { PresenceBook } from "./presence.ts";
import { settings } from "./settings.ts";
import { collectHealth, forgetHealth, healthFailed, loadHealth } from "./health.ts";
import { forgetTrends, trendsFailed } from "./trends.ts";
import { githubOn, openPulls, withPrStates } from "./github.ts";
import { OLDER, honoursDeadlines, launcherDown, launcherReady } from "./launcher.ts";
import { noteImages } from "./images.ts";
import { dropSpent, snooze, snoozes, withSnoozes } from "./snooze.ts";
import { quotaList, refreshQuotas } from "./quotas.ts";
import { collectRoutes } from "./routes.ts";
import { collectHookSessions, collectRegistrySessions } from "./sessions.ts";
import { worktreeList } from "./worktrees.ts";

/** Consecutive bad readings before a host counts as down. */
const DOWN_AFTER = 2;

const ok = (): SourceStatus => ({ ok: true, error: null, at: Date.now() });
/** Answered, but some of it is missing: the old values are kept for that part. */
const partial = (error: string): SourceStatus => ({ ok: false, error, at: Date.now() });
const fail = (err: unknown, prev: SourceStatus): SourceStatus => ({
  ok: false,
  error: err instanceof Error ? err.message : String(err),
  at: prev.at,
});

let hosts: HostState[] = [];
let alerts: HostState["alerts"] = [];
let routes: Route[] = [];
let sessions: Session[] = [];
let events: HoloEvent[] = [];
let lan: LanDevice[] = [];
let health: HealthItem[] = [];
const sources: HoloState["sources"] = {
  prometheus: { ok: false, error: "not yet", at: null },
  grafana: { ok: false, error: "not yet", at: null },
  sessions: { ok: false, error: "not yet", at: null },
  routes: { ok: false, error: "not yet", at: null },
  lan: { ok: false, error: "not yet", at: null },
  github: { ok: false, error: "not yet", at: null },
  quotas: { ok: false, error: "not yet", at: null },
  launcher: { ok: false, error: "not yet", at: null },
};
const off = (): SourceStatus => ({ ok: true, error: null, at: null, off: true });
let primed = { infra: false, routes: false, sessions: false, alerts: false };

/**
 * The log on disk: one event per line, appended as it happens. It keeps far
 * more than the screen shows (the last KEEP_EVENTS after a compaction).
 */
const KEEP_EVENTS = 10_000;
let journal: Journal<HoloEvent> | null = null;
const eventJournal = () => (journal ??= new Journal<HoloEvent>(join(CONFIG.dataDir, "events.jsonl"), 4 * 1024 * 1024));

export function loadEvents(): void {
  const j = eventJournal();
  if (!j.exists) {
    // events.json (newest first, rewritten on every change) from before
    const legacy = takeLegacy<HoloEvent>(join(CONFIG.dataDir, "events.json"));
    if (legacy?.length) j.compact([...legacy].reverse());
  }
  const log = j.read();
  // one that was never closed (its end went unseen) does not come back to life a week later
  const recent = Date.now() - 86400_000;
  for (const e of log) if (e.at > recent) followOutage(openOutages, e);
  events = trimEvents(log.reverse());
}

/** What the log last said was down, by outageKey. */
const openOutages = new Map<string, HoloEvent>();
const outageKey = (e: HoloEvent) => `${OUTAGE[e.kind]?.[0] ?? "container"}:${e.host}/${e.kind.startsWith("blockade") ? "" : e.subject}`;

export function followOutage(open: Map<string, HoloEvent>, e: HoloEvent): void {
  const way = OUTAGE[e.kind]?.[1];
  if (way === "down") open.set(outageKey(e), e);
  else if (way === "up" || e.kind === "container_gone") open.delete(outageKey(e));
}

/**
 * The end of what the log has as down and is up now, when nobody saw it come
 * back: holonet was restarting, the site was behind a blockade in between, or
 * the container was made anew.
 */
export function recovered(open: Map<string, HoloEvent>, fresh: HoloEvent[], isUp: (kind: string, e: HoloEvent) => boolean): HoloEvent[] {
  const left = new Map(open);
  for (const e of fresh) followOutage(left, e);
  return [...left.values()].flatMap((e) => {
    const kind = OUTAGE[e.kind]![0];
    return isUp(kind, e) ? [{ at: Date.now(), kind: `${kind}_${kind === "blockade" ? "end" : "up"}` as HoloEvent["kind"], host: e.host, subject: kind === "blockade" ? "" : e.subject }] : [];
  });
}

const infraUp = (hosts: HostState[]) => (kind: string, e: HoloEvent) => {
  const h = hosts.find((x) => x.id === e.host);
  if (kind === "host") return h?.up === true;
  if (kind === "tunnel") return Boolean(h?.tunnelConnections);
  return kind === "container" && h?.containers.find((c) => c.name === e.subject)?.status === "running";
};
const routesUp = (routes: Route[]) => (kind: string, e: HoloEvent) =>
  kind === "blockade" ? !routes.some((r) => r.blocked) : kind === "route" && routes.some((r) => routeName(r) === e.subject && r.ok === true);

/** What happened since `from`, summed up; read from the whole log on disk, not just what is on screen. */
export function digestSince(from: number): Digest {
  const list = eventJournal().read().filter((e) => e.at > from);
  return digest(list, from);
}

function emit(list: HoloEvent[]): void {
  if (!list.length) return;
  const j = eventJournal();
  for (const e of list) {
    j.append(e);
    followOutage(openOutages, e);
  }
  if (j.oversized) j.compact(j.read().slice(-KEEP_EVENTS));
  events = trimEvents([...list.reverse(), ...events]);
}

export function diffInfra(prev: HostState[], next: HostState[]): HoloEvent[] {
  const out: HoloEvent[] = [];
  const at = Date.now();
  for (const h of next) {
    const p = prev.find((x) => x.id === h.id);
    if (!p) continue;
    if (p.up === true && h.up === false) out.push({ at, kind: "host_down", host: h.id, subject: h.id });
    if (p.up === false && h.up === true) out.push({ at, kind: "host_up", host: h.id, subject: h.id });
    if (p.tunnelConnections && h.tunnelConnections === 0) out.push({ at, kind: "tunnel_down", host: h.id, subject: h.id });
    if (p.tunnelConnections === 0 && h.tunnelConnections) out.push({ at, kind: "tunnel_up", host: h.id, subject: h.id, detail: String(h.tunnelConnections) });
    // A watcher that returns no containers is a scrape gap, not a mass exodus.
    if (!h.containers.length || !p.containers.length) continue;
    for (const c of h.containers) {
      const pc = p.containers.find((x) => x.name === c.name);
      if (!pc) {
        out.push({ at, kind: "container_new", host: h.id, subject: c.name, detail: `${c.image}:${c.tag}` });
        continue;
      }
      if (pc.status === "running" && c.status !== "running") out.push({ at, kind: "container_down", host: h.id, subject: c.name, detail: c.status });
      if (pc.status !== "running" && c.status === "running") out.push({ at, kind: "container_up", host: h.id, subject: c.name });
      if (!pc.update && c.update) out.push({ at, kind: "update_available", host: h.id, subject: c.name, detail: c.update.tag });
      const sev = (v: typeof c.vulns) => (v ? v.critical * 1000 + v.high : 0);
      if (pc.vulns && c.vulns && sev(c.vulns) > sev(pc.vulns)) {
        out.push({ at, kind: "vulns_up", host: h.id, subject: c.name, detail: `C${c.vulns.critical} H${c.vulns.high}` });
      } else if (pc.vulns && c.vulns && sev(c.vulns) < sev(pc.vulns)) {
        out.push({ at, kind: "vulns_down", host: h.id, subject: c.name, detail: `C${c.vulns.critical} H${c.vulns.high}` });
      }
    }
    for (const pc of p.containers) {
      if (!h.containers.some((x) => x.name === pc.name)) out.push({ at, kind: "container_gone", host: h.id, subject: pc.name });
    }
  }
  return out;
}

export function diffAlerts(prev: HostState["alerts"], next: HostState["alerts"]): HoloEvent[] {
  const at = Date.now();
  const id = (a: HostState["alerts"][number]) => a.id;
  const firing = (list: typeof next) => new Set(list.filter((a) => a.state === "Alerting").map(id));
  const before = firing(prev);
  const after = firing(next);
  const out: HoloEvent[] = [];
  for (const a of next) if (a.state === "Alerting" && !before.has(id(a))) out.push({ at, kind: "alert_firing", host: a.host, subject: a.name, detail: a.summary, level: a.level, id: a.id });
  for (const a of prev) if (a.state === "Alerting" && !after.has(id(a))) out.push({ at, kind: "alert_resolved", host: a.host, subject: a.name, level: a.level, id: a.id });
  return out;
}

/** For the log: a local session's message carries the command it wants to run, which is not kept. */
const waitingDetail = (s: Session) => (s.source === "registry" ? s.message?.split(": ")[0] : s.message) ?? undefined;

export function diffSessions(prev: Session[], next: Session[]): HoloEvent[] {
  const at = Date.now();
  const out: HoloEvent[] = [];
  for (const s of next) {
    const p = prev.find((x) => x.key === s.key);
    if (!p) {
      if (s.state !== "ended" && s.state !== "offline") out.push({ at, kind: "session_started", host: s.host, subject: s.name, detail: s.project });
      continue;
    }
    if (p.state === "busy" && s.state === "idle") out.push({ at, kind: "session_done", host: s.host, subject: s.name, detail: s.project });
    if (p.state !== "waiting" && s.state === "waiting") out.push({ at, kind: "session_waiting", host: s.host, subject: s.name, detail: waitingDetail(s) });
    if (p.state !== "ended" && s.state === "ended") out.push({ at, kind: "session_ended", host: s.host, subject: s.name });
  }
  for (const p of prev) {
    // Offline sessions are forgotten quietly: that is not the moment they ended.
    if (p.state !== "ended" && p.state !== "offline" && !next.some((x) => x.key === p.key)) out.push({ at, kind: "session_ended", host: p.host, subject: p.name });
  }
  return out;
}

const routeName = (r: Route) => r.url.replace(/^https?:\/\//, "");

export function diffRoutes(prev: Route[], next: Route[]): HoloEvent[] {
  const at = Date.now();
  const out: HoloEvent[] = [];
  for (const r of next) {
    const p = prev.find((x) => x.url === r.url);
    if (!p || p.ok === null || r.ok === null) continue;
    const name = routeName(r);
    if (p.ok && !r.ok) out.push({ at, kind: "route_down", host: r.host === "edge" ? null : r.host, subject: name, detail: r.error ?? String(r.status) });
    if (!p.ok && r.ok) out.push({ at, kind: "route_up", host: r.host === "edge" ? null : r.host, subject: name });
  }
  const blockedBefore = prev.filter((r) => r.blocked).length;
  const blockedNow = next.filter((r) => r.blocked).length;
  if (!blockedBefore && blockedNow) out.push({ at, kind: "blockade_start", host: null, subject: String(blockedNow) });
  if (blockedBefore && !blockedNow) out.push({ at, kind: "blockade_end", host: null, subject: "" });
  return out;
}

const downStreak = new Map<string, number>();

/** A single bad reading (a missed scrape) keeps the previous "up". */
export function debounceDown(prev: HostState[], next: HostState[], streak: Map<string, number>): HostState[] {
  return next.map((h) => {
    const p = prev.find((x) => x.id === h.id);
    if (h.up !== false) {
      streak.delete(h.id);
      return h;
    }
    const n = (streak.get(h.id) ?? 0) + 1;
    streak.set(h.id, n);
    return p?.up === true && n < DOWN_AFTER ? { ...h, up: true } : h;
  });
}

export async function refreshInfra(): Promise<void> {
  try {
    const { hosts: collected, failed } = await collectInfra(hosts);
    const next = debounceDown(hosts, collected, downStreak);
    const updated = noteImages(next.flatMap((h) => h.containers));
    // recreated with another image: that is an update, not a new container
    const isUpdate = (e: HoloEvent) => e.kind === "container_new" && updated.some((u) => u.host === e.host && u.subject === e.subject);
    const fresh = [...(primed.infra ? diffInfra(hosts, next).filter((e) => !isUpdate(e)) : []), ...updated];
    emit([...fresh, ...recovered(openOutages, fresh, infraUp(next))]);
    hosts = next;
    primed.infra = true;
    // also those of the slower rounds: what they say is old until they are answered
    const unanswered = [...failed, ...healthFailed(), ...trendsFailed()];
    sources.prometheus = unanswered.length ? partial(`${unanswered.length} queries failed: ${unanswered.join(", ")}`) : ok();
  } catch (err) {
    sources.prometheus = fail(err, sources.prometheus);
  }
  let answered = false;
  try {
    const on = grafanaOn();
    const next = on ? await collectAlerts() : [];
    answered = on;
    if (primed.alerts) emit(diffAlerts(alerts, next));
    alerts = next;
    primed.alerts = true;
    sources.grafana = on ? ok() : off();
  } catch (err) {
    sources.grafana = fail(err, sources.grafana);
  }
  dropSpent(hosts, answered ? alerts : null);
}

export function restoreHealth(): void {
  health = loadHealth();
}
/** For another Prometheus: the health and the last 24 h of the one before go. */
export function restartPrometheus(): void {
  health = [];
  forgetHealth();
  forgetTrends();
}
export async function refreshHealth(): Promise<void> {
  health = await collectHealth(health);
}

export const currentSessions = () => sessions;

export function refreshSessions(): void {
  try {
    const local = collectRegistrySessions();
    const next = [...local, ...collectHookSessions(new Set(local.map((s) => s.id)))];
    if (primed.sessions) emit(diffSessions(sessions, next));
    sessions = next;
    primed.sessions = true;
    sources.sessions = ok();
  } catch (err) {
    sources.sessions = fail(err, sources.sessions);
  }
}

export async function refreshRoutes(): Promise<void> {
  try {
    const next = await collectRoutes();
    const fresh = primed.routes ? diffRoutes(routes, next) : [];
    emit([...fresh, ...recovered(openOutages, fresh, routesUp(next))]);
    routes = next;
    primed.routes = true;
    sources.routes = ok();
  } catch (err) {
    sources.routes = fail(err, sources.routes);
  }
}

const githubErrors = new Map<string, string>();
/** Asks GitHub something and keeps note of whether it answers: one part failing is enough to say so. */
export async function viaGithub(part: string, ask: () => Promise<void>): Promise<void> {
  try {
    if (!githubOn()) {
      githubErrors.clear();
      sources.github = off();
      return;
    }
    await ask();
    githubErrors.delete(part);
  } catch (err) {
    githubErrors.set(part, err instanceof Error ? err.message : String(err));
  }
  const [error] = githubErrors.values();
  sources.github = error ? fail(error, sources.github) : ok();
}

/** The program on the host: stopped is not the same as never set up. */
export async function refreshLauncher(): Promise<void> {
  try {
    if (launcherReady()) sources.launcher = (await honoursDeadlines()) ? ok() : partial(OLDER);
    else if (launcherDown()) throw new Error("the launcher is not running");
    else sources.launcher = off();
  } catch (err) {
    sources.launcher = fail(err, sources.launcher);
  }
}

/** What is left of the plans of the AI tools. */
export async function refreshPlans(): Promise<void> {
  try {
    const silent = await refreshQuotas();
    sources.quotas = silent === null ? off() : silent.length ? partial(silent.join("; ")) : ok();
  } catch (err) {
    sources.quotas = fail(err, sources.quotas);
  }
}

/**
 * LAN devices on disk: one line per device whenever it changes (or every
 * LAN_RESAVE_MS), the last line of a MAC wins.
 */
let lanJournal: Journal<LanDevice> | null = null;
const lanDisk = () => (lanJournal ??= new Journal<LanDevice>(join(CONFIG.dataDir, "lan.jsonl"), 1024 * 1024));
/** What is on disk per MAC: its key and when it was written. */
const lanSaved = new Map<string, { key: string; at: number }>();
let lanBaseline = false;
let lanScanning = false;
/** Home Assistant's last good answer: kept while it does not reply. */
let haDevices: Map<string, LanHa> | null = null;
let presence: PresenceBook = {};
const presenceFile = () => join(CONFIG.dataDir, "lan-presence.json");

export function loadLan(): void {
  const j = lanDisk();
  const byMac = new Map<string, LanDevice>();
  // every line on disk adds to what the device has shown (names, services, ports)
  for (const d of j.read()) byMac.set(d.mac, { ...d, past: pastOf(byMac.get(d.mac)?.past ?? d.past, d) });
  presence = readPresence(presenceFile());
  const now = Date.now();
  lan = sortLan([...byMac.values()].filter((d) => now - d.lastSeen <= LAN_FORGET_MS).map((d) => ({ ...hinted(d), online: false })));
  for (const d of lan) lanSaved.set(d.mac, { key: lanKey(d), at: d.lastSeen });
  // With nothing known yet, the first scan is the baseline: no "new device" for each of them.
  lanBaseline = lan.length > 0;
}

export async function refreshLan(): Promise<void> {
  const cidr = settings().lanCidr;
  if (!cidr) {
    sources.lan = off();
    return;
  }
  if (lanScanning) return;
  lanScanning = true;
  try {
    let haError: string | null = null;
    const [scan] = await Promise.all([
      scanLan(cidr),
      collectHa().then((m) => void (haDevices = m), (err) => void (haError = err instanceof Error ? err.message : String(err))),
    ]);
    const now = Date.now();
    const { devices: merged, fresh } = mergeLan(lan, scan.devices, now);
    const devices = withHa(merged, haDevices);
    presence = countPresence(presence, devices.map((d) => d.mac), new Set(scan.devices.map((d) => d.mac)), now);
    writePresence(presenceFile(), presence);
    if (lanBaseline) {
      emit(fresh.map((d) => ({ at: now, kind: "lan_new", host: null, subject: d.names[0] ?? d.ip, detail: `${d.what}|${d.brand ?? ""}|${d.ip}` })));
    }
    lanBaseline = true;
    const j = lanDisk();
    for (const d of devices) {
      const saved = lanSaved.get(d.mac);
      const key = lanKey(d);
      if (d.online && (!saved || saved.key !== key || now - saved.at > LAN_RESAVE_MS)) {
        j.append(d);
        lanSaved.set(d.mac, { key, at: now });
      }
    }
    if (j.oversized) j.compact(devices);
    for (const mac of lanSaved.keys()) if (!devices.some((d) => d.mac === mac)) lanSaved.delete(mac);
    lan = devices;
    sources.lan = haError ? partial(haError) : ok();
  } catch (err) {
    sources.lan = fail(err, sources.lan);
  } finally {
    lanScanning = false;
  }
}

/** Puts off an alert or an update that is there now; an error string when it cannot be. */
export const snoozeNow = (body: Record<string, unknown>, user: string) => snooze(body, hosts, alerts, user);

export function snapshot(): HoloState {
  const awake = withSnoozes(hosts.map((h) => ({ ...h, alerts: alerts.filter((a) => a.host === h.id) })), alerts.filter((a) => a.host === null), snoozes());
  return {
    generatedAt: Date.now(),
    hosts: awake.hosts,
    sessions: withPrStates(sessions),
    routes,
    events,
    strayAlerts: awake.strayAlerts,
    lan: lan.map((d) => ({ ...applyLanSettings(d, settings()), presence: presenceOf(presence[d.mac]) })),
    settings: settings(),
    health,
    snoozed: awake.snoozed,
    pulls: openPulls(),
    worktrees: worktreeList(sessions),
    quotas: quotaList(),
    // a copy: the server compares this state with the next one
    sources: { ...sources },
  };
}
