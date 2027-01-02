// Claude Code sessions: the local session registries (every live session on this
// machine, with or without Remote Control) plus sessions reported by hooks from
// other machines.

import { existsSync, openSync, readFileSync, readSync, readdirSync, closeSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { QUOTA_ENTRYPOINT } from "../shared/quotas.ts";
import type { Session, SessionState } from "../shared/types.ts";
import { CONFIG } from "./config.ts";
import { Journal, takeLegacy } from "./journal.ts";
import { settings } from "./settings.ts";

/** The machine this server runs on, as named in the settings. */
const localHost = () => settings().localHost || "local";

interface RegistryEntry {
  pid: number;
  sessionId: string;
  cwd: string;
  startedAt?: number;
  procStart?: string;
  version?: string;
  kind?: string;
  entrypoint?: string;
  name?: string;
  nameSource?: string;
  bridgeSessionId?: string;
  status?: string;
  statusUpdatedAt?: number;
  /** While status is "waiting": "permission prompt", … */
  waitingFor?: string;
}

/** The session's own page on claude.ai, from its Remote Control id. */
export const rcUrl = (bridgeId: string | null | undefined) => (bridgeId && /^session_[A-Za-z0-9]{8,64}$/.test(bridgeId) ? `https://claude.ai/code/${bridgeId}` : null);

const clip = (s: string | null | undefined, n: number) => {
  if (!s) return null;
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat || null;
};

export function projectOf(cwd: string): string {
  const root = cwd.split("/.claude/worktrees/")[0].replace(/[\\/]+$/, "");
  return basename(root.replace(/\\/g, "/")) || cwd;
}

/** Shortens file mentions (@"/long/path/file.png") to their file name. */
function tidyPrompt(text: string | null): string | null {
  if (!text) return text;
  return text.replace(/@"([^"]+)"|@(\S*\/\S+)/g, (_m, quoted: string | undefined, bare: string | undefined) => `📎${basename(quoted ?? bare ?? "")}`);
}

function mapStatus(status: string | undefined): SessionState {
  const s = (status ?? "").toLowerCase();
  if (s === "busy" || s === "running" || s === "working") return "busy";
  if (/wait|permission|input|ask/.test(s)) return "waiting";
  return "idle";
}

/** True when the pid is alive and is the same process (start time matches). */
function isAlive(pid: number, procStart: string | undefined): boolean {
  try {
    const stat = readFileSync(join(CONFIG.procDir, String(pid), "stat"), "utf8");
    if (!procStart) return true;
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fields[19] === procStart;
  } catch {
    return false;
  }
}

// --- transcript digest (first prompt, last prompt, last PR) -----------------

interface Digest {
  key: string; // size:mtime
  mission: string | null;
  lastPrompt: string | null;
  pr: Session["pr"];
  /** The tool call it has not had an answer for: what a permission prompt is about. */
  asks: string | null;
}

const digestCache = new Map<string, Digest>();
const transcriptPathCache = new Map<string, { path: string | null; at: number }>();
/** A session whose transcript is not there yet is looked up again after this. */
const MISSING_RETRY_MS = 30_000;

function findTranscript(configDir: string, sessionId: string): string | null {
  const cacheKey = `${configDir}|${sessionId}`;
  const cached = transcriptPathCache.get(cacheKey);
  if (cached?.path && existsSync(cached.path)) return cached.path;
  if (cached && !cached.path && Date.now() - cached.at < MISSING_RETRY_MS) return null;
  const projects = join(configDir, "projects");
  let found: string | null = null;
  try {
    for (const dir of readdirSync(projects)) {
      const candidate = join(projects, dir, `${sessionId}.jsonl`);
      if (existsSync(candidate)) {
        found = candidate;
        break;
      }
    }
  } catch {
    // no projects dir
  }
  transcriptPathCache.set(cacheKey, { path: found, at: Date.now() });
  return found;
}

function readSlice(path: string, start: number, length: number): string {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(length);
    const n = readSync(fd, buf, 0, length, start);
    return buf.subarray(0, n).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function userText(record: { message?: { content?: unknown }; isMeta?: boolean }): string | null {
  if (record.isMeta) return null;
  const content = record.message?.content;
  let text: string | null = null;
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    const part = content.find((p: { type?: string }) => p?.type === "text") as { text?: string } | undefined;
    text = part?.text ?? null;
  }
  if (!text) return null;
  const trimmed = text.trim();
  // Skip injected context, slash-command wrappers and tool plumbing.
  if (trimmed.startsWith("<") || trimmed.startsWith("[Request interrupted")) return null;
  return trimmed;
}

function parseLines(chunk: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of chunk.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // partial line at a chunk boundary
    }
  }
  return out;
}

interface ToolUse {
  type?: string;
  id?: string;
  name?: string;
  tool_use_id?: string;
  input?: Record<string, unknown>;
}

/** The first tool call without a result, as "Bash: git push", or the question it asks. */
export function pendingCall(records: Record<string, unknown>[]): string | null {
  const open = new Map<string, ToolUse>();
  for (const r of records) {
    const content = (r.message as { content?: unknown } | undefined)?.content;
    if (r.isSidechain || !Array.isArray(content)) continue;
    // a new order from the person leaves behind whatever was pending
    if (r.type === "user" && !content.some((p: ToolUse) => p?.type === "tool_result")) open.clear();
    for (const p of content as ToolUse[]) {
      if (p?.type === "tool_use" && p.id) open.set(p.id, p);
      if (p?.type === "tool_result" && p.tool_use_id) open.delete(p.tool_use_id);
    }
  }
  const call = open.values().next().value;
  if (!call?.name) return null;
  const input = call.input ?? {};
  const question = (input.questions as { question?: unknown }[] | undefined)?.[0]?.question;
  if (typeof question === "string") return question;
  const about = ["command", "file_path", "notebook_path", "url", "query", "pattern", "description"].map((k) => input[k]).find((v) => typeof v === "string" && v);
  return about ? `${call.name}: ${about}` : call.name;
}

function digestTranscript(path: string): Digest {
  const st = statSync(path);
  const key = `${st.size}:${st.mtimeMs}`;
  const cached = digestCache.get(path);
  if (cached?.key === key) return cached;

  const HEAD = 256 * 1024;
  const TAIL = 512 * 1024;
  let mission = cached?.mission ?? null;
  if (!mission) {
    for (const r of parseLines(readSlice(path, 0, Math.min(HEAD, st.size)))) {
      if (r.type === "user") {
        mission = userText(r as never);
        if (mission) break;
      }
    }
  }
  let lastPrompt: string | null = null;
  let pr: Session["pr"] = null;
  const tail = parseLines(readSlice(path, Math.max(0, st.size - TAIL), Math.min(TAIL, st.size)));
  for (const r of tail) {
    if (r.type === "last-prompt" && typeof r.lastPrompt === "string") lastPrompt = r.lastPrompt;
    if (r.type === "pr-link" && typeof r.prUrl === "string" && r.prUrl.startsWith("https://github.com/")) {
      pr = { number: Number(r.prNumber), url: r.prUrl, repo: String(r.prRepository ?? "") };
    }
  }
  const digest: Digest = { key, mission: clip(tidyPrompt(mission), 240), lastPrompt: clip(tidyPrompt(lastPrompt), 240), pr, asks: clip(pendingCall(tail), 200) };
  digestCache.set(path, digest);
  return digest;
}

/** The conversation held last with this folder as its own. */
export function lastSessionIn(cwd: string): { name: string; at: number } | null {
  let best: { path: string; at: number } | null = null;
  for (const configDir of CONFIG.claudeDirs) {
    // the way Claude Code names the folder of a project
    const dir = join(configDir, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
    try {
      for (const file of readdirSync(dir)) {
        const at = file.endsWith(".jsonl") ? statSync(join(dir, file)).mtimeMs : 0;
        if (at > (best?.at ?? 0)) best = { path: join(dir, file), at };
      }
    } catch {
      // no conversation there
    }
  }
  if (!best) return null;
  try {
    const name = clip(digestTranscript(best.path).mission, 80);
    return name ? { name, at: Math.round(best.at) } : null;
  } catch {
    return null;
  }
}

/** The folder each local session works in. */
const cwds = new Map<string, string>();
export const cwdOf = (key: string): string | null => cwds.get(key) ?? null;

// --- local registry ----------------------------------------------------------

export function collectRegistrySessions(): Session[] {
  const sessions: Session[] = [];
  const seenKeys = new Set<string>();
  const seenTranscripts = new Set<string>();
  for (const configDir of CONFIG.claudeDirs) {
    const dir = join(configDir, "sessions");
    let files: string[];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch {
      continue;
    }
    for (const file of files) {
      let entry: RegistryEntry;
      try {
        entry = JSON.parse(readFileSync(join(dir, file), "utf8"));
      } catch {
        continue;
      }
      // the launcher asking Claude Code what is left of the plan is not a session
      if (!entry.sessionId || entry.entrypoint === QUOTA_ENTRYPOINT || !isAlive(entry.pid, entry.procStart)) continue;
      seenKeys.add(`${configDir}|${entry.sessionId}`);
      const transcript = findTranscript(configDir, entry.sessionId);
      if (transcript) seenTranscripts.add(transcript);
      const digest = transcript ? digestTranscript(transcript) : null;
      const state = mapStatus(entry.status);
      cwds.set(`${localHost()}/${entry.sessionId}`, entry.cwd);
      const customName = entry.nameSource && entry.nameSource !== "derived" ? entry.name : null;
      sessions.push({
        key: `${localHost()}/${entry.sessionId}`,
        host: localHost(),
        source: "registry",
        id: entry.sessionId,
        name: clip(customName ?? digest?.mission ?? entry.name ?? entry.sessionId, 80)!,
        project: projectOf(entry.cwd),
        kind: entry.kind ?? "interactive",
        entrypoint: entry.entrypoint ?? null,
        rc: Boolean(entry.bridgeSessionId),
        rcUrl: rcUrl(entry.bridgeSessionId),
        state,
        stateSince: entry.statusUpdatedAt ?? null,
        startedAt: entry.startedAt ?? null,
        mission: digest?.mission ?? null,
        lastPrompt: digest?.lastPrompt ?? null,
        message: state === "waiting" ? (digest?.asks ?? clip(entry.waitingFor, 200)) : null,
        pr: digest?.pr ?? null,
        version: entry.version ?? null,
      });
    }
  }
  for (const key of cwds.keys()) if (!sessions.some((s) => s.key === key)) cwds.delete(key);
  // Forget sessions that are gone, so the caches stay the size of what is live.
  for (const key of transcriptPathCache.keys()) if (!seenKeys.has(key)) transcriptPathCache.delete(key);
  for (const path of digestCache.keys()) if (!seenTranscripts.has(path)) digestCache.delete(path);
  return sessions;
}

// --- hook-reported sessions --------------------------------------------------

interface HookSession extends Session {
  lastEventAt: number;
  /** sentAt of the newest report applied; older ones arriving late are dropped. */
  lastSentAt?: number;
}

const hookSessions = new Map<string, HookSession>();
/**
 * Hook sessions on disk: every change appends the session as one line, a
 * forgotten one appends a tombstone. Loading keeps the last line per key; the
 * file is compacted to the live sessions past 1 MB, once it has doubled.
 */
type HookLine = HookSession | { key: string; gone: true };
let journal: Journal<HookLine> | null = null;
const hookJournal = () => (journal ??= new Journal<HookLine>(join(CONFIG.dataDir, "hook-sessions.jsonl"), 1024 * 1024));

export function loadHookSessions(): void {
  const j = hookJournal();
  if (!j.exists) {
    const legacy = takeLegacy<HookSession>(join(CONFIG.dataDir, "hook-sessions.json"));
    if (legacy?.length) j.compact(legacy);
  }
  for (const line of j.read()) {
    if ("gone" in line) hookSessions.delete(line.key);
    else hookSessions.set(line.key, line);
  }
}

function persist(line: HookLine): void {
  const j = hookJournal();
  j.append(line);
  if (j.oversized) j.compact([...hookSessions.values()]);
}

interface HookEvent {
  session_id: string;
  cwd: string | null;
  hook_event_name: string;
  prompt: string | null;
  message: string | null;
  notification_type: string | null;
  /** Of a SessionStart: startup, resume, clear or compact. */
  source: string | null;
}

interface HookRegistry {
  kind: string | null;
  entrypoint: string | null;
  name: string | null;
  nameSource: string | null;
  bridgeSessionId: string | null;
  version: string | null;
  cwd: string | null;
}

export interface HookReport {
  host: string;
  sentAt: number | null;
  event: HookEvent;
  registry: HookRegistry | null;
}

const HOST_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
// not starting with a dash: it ends up after "claude --resume"
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** A string field, cut to max; anything else becomes null. */
function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value ? value.slice(0, max) : null;
}

/** Checks and trims a hook body; returns an error string for bad input. */
export function parseHookBody(raw: unknown): HookReport | string {
  if (!raw || typeof raw !== "object") return "bad body";
  const body = raw as Record<string, unknown>;
  const host = typeof body.host === "string" ? body.host.toLowerCase().trim() : "";
  if (!HOST_RE.test(host)) return "bad host";
  const ev = body.event as Record<string, unknown> | undefined;
  if (!ev || typeof ev !== "object") return "bad event";
  const sessionId = text(ev.session_id, 100);
  const eventName = text(ev.hook_event_name, 40);
  if (!sessionId || !ID_RE.test(sessionId) || !eventName) return "bad event";
  const reg = body.registry as Record<string, unknown> | null | undefined;
  const sentAt = typeof body.sentAt === "number" && Number.isFinite(body.sentAt) ? body.sentAt : null;
  return {
    host,
    sentAt,
    event: {
      session_id: sessionId,
      cwd: text(ev.cwd, 500),
      hook_event_name: eventName,
      prompt: text(ev.prompt, 2000),
      message: text(ev.message, 1000),
      notification_type: text(ev.notification_type, 60),
      source: text(ev.source, 20),
    },
    registry:
      reg && typeof reg === "object"
        ? {
            kind: text(reg.kind, 40),
            entrypoint: text(reg.entrypoint, 40),
            name: text(reg.name, 200),
            nameSource: text(reg.nameSource, 40),
            bridgeSessionId: text(reg.bridgeSessionId, 100),
            version: text(reg.version, 40),
            cwd: text(reg.cwd, 500),
          }
        : null,
  };
}

/**
 * What a Notification means. Claude Code also notifies when it has been idle
 * for a while ("Claude is waiting for your input"): that is not a question.
 */
export function notificationState(type: string | null, message: string | null): SessionState | null {
  if (type === "idle_prompt") return "idle";
  if (type === "auth_success") return null;
  if (type) return "waiting"; // permission_prompt, elicitation_dialog, ...
  if (message && /waiting for your input/i.test(message)) return "idle";
  return "waiting";
}

/**
 * Whoever has the hook token could make up sessions without end: the oldest of
 * a machine makes room, and so does the machine quiet for longest, unless it is
 * one of the settings (40 at most).
 */
const MAX_PER_HOST = 200;
const MAX_HOSTS = 50;
function makeRoom(host: string): void {
  const all = [...hookSessions.values()].sort((a, b) => a.lastEventAt - b.lastEventAt);
  const own = all.filter((s) => s.host === host);
  const drop = own.slice(0, Math.max(0, own.length - MAX_PER_HOST + 1));
  if (!own.length) {
    // from the last heard to the quietest
    const hosts = [...new Set(all.toReversed().map((s) => s.host))];
    const spare = hosts.filter((h) => !settings().hosts.some((x) => x.id === h)).toReversed().slice(0, Math.max(0, hosts.length - MAX_HOSTS + 1));
    drop.push(...all.filter((s) => spare.includes(s.host)));
  }
  for (const s of drop) {
    hookSessions.delete(s.key);
    persist({ key: s.key, gone: true });
  }
}

/** A date this far ahead of our clock, when the next one is this far behind it, was a mistake: it must not silence the session until it comes. */
const AHEAD_MS = 5 * 60_000;

/** Applies one hook report. Returns an error string for bad input. */
export function applyHook(raw: unknown, now = Date.now()): string | null {
  const report = parseHookBody(raw);
  if (typeof report === "string") return report;
  const { host, event: ev, registry: reg } = report;
  const key = `${host}/${ev.session_id}`;
  const prev = hookSessions.get(key);
  // Hooks post in the background, so a report can overtake an older one.
  // By the clock of the machine, which may be a while ahead of ours and still tell which came first.
  if (prev?.lastSentAt && report.sentAt && report.sentAt < prev.lastSentAt) {
    if (prev.lastSentAt <= now + AHEAD_MS || report.sentAt >= prev.lastSentAt - AHEAD_MS) return null;
    prev.lastSentAt = 0;
  }
  if (!prev) makeRoom(host);
  const s: HookSession = prev ?? {
    key,
    host,
    source: "hook",
    id: ev.session_id,
    name: ev.session_id.slice(0, 8),
    project: projectOf(ev.cwd ?? reg?.cwd ?? "?"),
    kind: "interactive",
    entrypoint: null,
    rc: null,
    state: "idle",
    stateSince: now,
    startedAt: now,
    mission: null,
    lastPrompt: null,
    message: null,
    pr: null,
    version: null,
    lastEventAt: now,
  };
  if (ev.cwd) s.project = projectOf(ev.cwd);
  if (reg) {
    s.rc = Boolean(reg.bridgeSessionId);
    s.rcUrl = rcUrl(reg.bridgeSessionId);
    s.kind = reg.kind ?? s.kind;
    s.entrypoint = reg.entrypoint ?? s.entrypoint;
    s.version = reg.version ?? s.version;
    if (reg.name && reg.nameSource !== "derived") s.name = clip(reg.name, 80)!;
  }
  const setState = (state: SessionState) => {
    if (s.state !== state) s.stateSince = now;
    s.state = state;
  };
  switch (ev.hook_event_name) {
    case "SessionStart":
      // compacting is part of the job at hand, not the start of anything
      if (ev.source !== "compact" || !prev) setState("idle");
      break;
    case "PostToolUse":
      // You answered: it is at work again. One of a helper left running after
      // the end of the turn does not make the session busy.
      if (prev && s.state !== "waiting") {
        // too many to write each one down
        s.lastEventAt = now;
        if (report.sentAt) s.lastSentAt = Math.max(s.lastSentAt ?? 0, report.sentAt);
        return null;
      }
      s.message = null;
      setState("busy");
      break;
    case "UserPromptSubmit":
      s.lastPrompt = clip(tidyPrompt(ev.prompt ?? null), 240);
      s.mission ??= s.lastPrompt;
      if (s.name === s.id.slice(0, 8) && s.mission) s.name = clip(s.mission, 80)!;
      s.message = null;
      setState("busy");
      break;
    case "Stop":
      s.message = null;
      setState("idle");
      break;
    case "Notification": {
      const state = notificationState(ev.notification_type, ev.message);
      if (state === "waiting") s.message = clip(ev.message, 200);
      if (state === "idle") s.message = null;
      if (state) setState(state);
      break;
    }
    case "SessionEnd":
      setState("ended");
      break;
    default:
      break;
  }
  s.lastEventAt = now;
  if (report.sentAt) s.lastSentAt = Math.max(s.lastSentAt ?? 0, report.sentAt);
  hookSessions.set(key, s);
  persist(s);
  return null;
}

export function collectHookSessions(localIds: Set<string>): Session[] {
  const now = Date.now();
  const out: Session[] = [];
  for (const [key, s] of hookSessions) {
    const age = now - s.lastEventAt;
    const forgetAfter = s.state === "ended" ? 15 * 60_000 : CONFIG.hookForgetMs;
    if (age > forgetAfter) {
      hookSessions.delete(key);
      persist({ key, gone: true });
      continue;
    }
    if (localIds.has(s.id)) continue; // the registry already shows it
    const { lastEventAt, lastSentAt, ...session } = s;
    if (session.state !== "ended" && age > CONFIG.hookOfflineMs) session.state = "offline";
    out.push(session);
  }
  return out;
}
