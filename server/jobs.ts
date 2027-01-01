// Tasks given to Claude: from something on the map to a session opened by the
// launcher (launcher/main.ts, on the host). The page only says which thing;
// the facts are looked up here, and every launch is confirmed with a passkey.

import type { Container, HoloState, Job, JobTask, VulnFinding } from "../shared/types.ts";
import { audit, confirmed, type Who } from "./auth.ts";
import { CONFIG } from "./config.ts";
import { db } from "./db.ts";
import { JobError, OLDER, ask, honoursDeadlines, launcherReady, mayBeDone } from "./launcher.ts";
import type { Site } from "./passkeys.ts";
import { snapshot } from "./state.ts";
import { readTask, taskKey } from "./tasks.ts";
import { notify } from "./telegram.ts";
import { vulnDetails } from "./vulns.ts";

const subjectOf = (task: JobTask) => (task.kind === "container" ? `${task.host}/${task.name}` : task.kind === "alert" ? task.host : "");

const about = (c: Container) => ({ host: c.host, name: c.name, image: c.image, tag: c.tag, update: c.update?.tag ?? null });

const WORST = { critical: 0, warning: 1, info: 2 } as const;

/** What is known about it right now, or null when there is nothing to do any more. */
export async function factsOf(task: JobTask, st: HoloState, cves = vulnDetails): Promise<Record<string, unknown> | null> {
  if (task.kind === "updates") {
    const containers = st.hosts.flatMap((h) => h.containers).filter((c) => c.update).slice(0, 60).map(about);
    return containers.length ? { containers } : null;
  }
  const host = st.hosts.find((h) => h.id === task.host);
  if (task.kind === "alert") {
    const alerts = (host?.alerts ?? []).filter((a) => a.state === "Alerting").sort((a, b) => WORST[a.level] - WORST[b.level]).slice(0, 30).map((a) => ({ name: a.name, level: a.level, summary: a.summary }));
    return alerts.length ? { host: task.host, alerts } : null;
  }
  const c = host?.containers.find((x) => x.name === task.name);
  if (!c) return null;
  const found = c.vulns ? await cves(c.host, c.name).then((d) => d.findings, () => []) : [];
  // one line per CVE, however many packages of the image have it
  const byId = new Map<string, VulnFinding & { pkgs: string[] }>();
  for (const f of found) {
    const known = byId.get(f.id);
    if (known) known.pkgs.push(f.pkg);
    else byId.set(f.id, { ...f, pkgs: [f.pkg] });
  }
  // the ones that can be fixed first: they are what an update is for
  const worst = [...byId.values()].sort((a, b) => Number(Boolean(b.kev)) - Number(Boolean(a.kev)) || Number(Boolean(b.fixed)) - Number(Boolean(a.fixed)) || Number(b.severity === "CRITICAL") - Number(a.severity === "CRITICAL"));
  return { ...about(c), stack: c.stack, status: c.status, cves: worst.slice(0, 20).map(({ id, pkgs, installed, fixed, severity, kev }) => ({ id, pkg: pkgs.join(", "), installed, fixed, severity, ...(kev ? { kev: true } : {}) })) };
}

type Row = Record<string, string | number | null>;
const GRACE_MS = 60_000;
/** Nobody has been able to say for this long how something went: it stays unknown. */
export const GIVE_UP_MS = 3600_000;
/** Which ones to look for this time: until their settle_at all of them, after it only once a minute. */
export function pacer() {
  let last = 0;
  return <T extends { settle_at?: unknown }>(rows: T[], now: number): T[] => {
    const slow = Math.abs(now - last) >= 60_000;
    const late = (r: T) => Number(r.settle_at) < now;
    const list = rows.filter((r) => r.settle_at !== null && (slow || !late(r)));
    if (slow && list.some(late)) last = now;
    return list;
  };
}

function toJob(r: Row, sessions = snapshot().sessions): Job {
  const live = r.status === "open" && r.session ? sessions.find((s) => s.source === "registry" && s.id.startsWith(String(r.session))) : undefined;
  const settling = r.settle_at !== null;
  const status = r.status as "starting" | "open" | "failed" | "closed";
  return {
    id: Number(r.id),
    at: Number(r.at),
    user: String(r.user),
    kind: r.kind as Job["kind"],
    subject: String(r.subject),
    // open for us, but gone from the machine: it ended by itself, or by hand
    status: status === "open" && !live && Date.now() - Number(r.at) > GRACE_MS ? "ended" : settling && status === "starting" ? "checking" : settling && status === "failed" ? "unknown" : status,
    state: live?.state ?? null,
    url: live?.rcUrl ?? null,
    error: r.error === null ? null : String(r.error),
  };
}

export function jobs(): Job[] {
  const sessions = snapshot().sessions;
  return (db().prepare("SELECT * FROM jobs ORDER BY id DESC LIMIT 20").all() as Row[]).map((r) => toJob(r, sessions));
}
const jobById = (id: number) => db().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as Row | undefined;

/** A restart in the middle of a launch: nobody is waiting for the launcher to say how it went. */
export function resumeJobs(): void {
  db().prepare("UPDATE jobs SET settle_at = at + ? WHERE status = 'starting' AND settle_at IS NULL").run(CONFIG.launcherWaitMs + CONFIG.launcherLateMs);
}

const label = (r: { id: number; kind: string; subject: string }) => `#${r.id}, ${r.kind} ${r.subject}`.trim();
function isOpen(user: string, r: Parameters<typeof label>[0], session: string, late = false): void {
  db().prepare("UPDATE jobs SET status = 'open', session = ?, error = NULL, settle_at = NULL WHERE id = ?").run(session, r.id);
  audit(user, "job_opened", { job: r.id, ...(late ? { late } : {}) });
  notify(`Holonet: ${user} opened a Claude session (${label(r)}).`);
}
function isNot(user: string, r: Parameters<typeof label>[0], error: string, late = false): void {
  db().prepare("UPDATE jobs SET status = 'failed', error = ?, settle_at = NULL WHERE id = ?").run(error, r.id);
  audit(user, "job_failed", { job: r.id, error, ...(late ? { late } : {}) });
  notify(`Holonet: ${user} tried to open a Claude session (${label(r)}) and it failed: ${error}`);
}

const due = pacer();
/** Finds out about the launches nobody said the end of, from the sessions the launcher has opened. */
export async function settleJobs(now = Date.now()): Promise<void> {
  const rows = due(db().prepare("SELECT * FROM jobs WHERE status = 'starting'").all() as Row[], now);
  if (!rows.length) return;
  const list = await ask("/sessions").then((r) => r.sessions as { id: string; job: number; at: number | null }[], () => null);
  for (const r of rows) {
    const user = String(r.user);
    const job = { id: Number(r.id), kind: String(r.kind), subject: String(r.subject) };
    // the numbers start again with a new database: an older session is not this one
    const found = list?.find((s) => s.job === job.id && (s.at ?? now) >= Number(r.at) - 5000);
    if (found) isOpen(user, job, found.id, true);
    else if (list && now > Number(r.settle_at)) isNot(user, job, "it took too long and no session was opened", true);
    else if (now > Number(r.settle_at) + GIVE_UP_MS) {
      const error = String(r.error ?? "the launcher did not say");
      // failed, but with its settle_at: that is how it is told from one that is known to have failed
      db().prepare("UPDATE jobs SET status = 'failed', error = ? WHERE id = ?").run(error, job.id);
      audit(user, "job_unknown", { job: job.id, error });
      notify(`Holonet: nobody could say whether the Claude session ${user} asked for (${label(job)}) was opened: ${error}`);
    }
  }
}

export async function launch(who: Who, body: Record<string, unknown>, site: Site): Promise<Job> {
  const task = readTask(body.task);
  if (!task) throw new JobError(400, "unknown task");
  if (!confirmed(who, `launch:${taskKey(task)}`, body.proof, site)) throw new JobError(403, "not confirmed");
  if (!launcherReady()) throw new JobError(503, "the launcher is not running");
  const sure = await honoursDeadlines().catch(() => false);
  const facts = await factsOf(task, snapshot());
  if (!facts) throw new JobError(409, "there is nothing to do about it any more");
  const subject = subjectOf(task);
  if (jobs().some((j) => j.kind === task.kind && j.subject === subject && (j.status === "open" || j.status === "starting" || j.status === "checking"))) throw new JobError(409, "there is already a session on this");
  const id = Number(db().prepare("INSERT INTO jobs (at, user, kind, subject, facts, status) VALUES (?, ?, ?, ?, ?, 'starting')").run(Date.now(), who.user, task.kind, subject, JSON.stringify(facts)).lastInsertRowid);
  audit(who.user, "job_launched", { job: id, kind: task.kind, subject });
  try {
    const { session } = await ask("/launch", { job: id, kind: task.kind, subject: `${task.kind} ${subject}`.trim(), lang: body.lang === "es" ? "es" : "en", facts });
    isOpen(who.user, { id, kind: task.kind, subject }, String(session));
  } catch (err) {
    const said = (err as Error).message;
    if (!mayBeDone(err, sure)) {
      isNot(who.user, { id, kind: task.kind, subject }, said);
      throw err;
    }
    const error = sure ? said : `${said}: ${OLDER}`;
    db().prepare("UPDATE jobs SET error = ?, settle_at = ? WHERE id = ?").run(error, Date.now() + CONFIG.launcherLateMs, id);
    audit(who.user, "job_checking", { job: id, error });
  }
  return toJob(jobById(id)!);
}

/** Ends the session; the conversation is kept by Claude Code. */
export async function closeJob(who: Who, id: unknown): Promise<void> {
  const row = jobById(Number(id));
  if (!row || row.status !== "open") throw new JobError(404, "no such open task");
  await ask("/stop", { session: row.session });
  db().prepare("UPDATE jobs SET status = 'closed', closed_at = ? WHERE id = ?").run(Date.now(), row.id);
  audit(who.user, "job_closed", { job: row.id });
}
