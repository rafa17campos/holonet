// Tasks given to Claude: from something on the map to a session opened by the
// launcher (launcher/main.ts, on the host). The page only says which thing;
// the facts are looked up here, and every launch is confirmed with a passkey.

import { existsSync } from "node:fs";
import { request } from "node:http";
import type { Container, HoloState, Job, JobTask, VulnFinding } from "../shared/types.ts";
import { audit, confirmed, type Who } from "./auth.ts";
import { CONFIG } from "./config.ts";
import { db } from "./db.ts";
import type { Site } from "./passkeys.ts";
import { snapshot } from "./state.ts";
import { readTask, taskKey } from "./tasks.ts";
import { notify } from "./telegram.ts";
import { vulnDetails } from "./vulns.ts";

export class JobError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const launcherReady = () => CONFIG.launcherSocket !== "" && existsSync(CONFIG.launcherSocket);

const subjectOf = (task: JobTask) => (task.kind === "container" ? `${task.host}/${task.name}` : task.kind === "alert" ? task.host : "");

const about = (c: Container) => ({ host: c.host, name: c.name, image: c.image, tag: c.tag, update: c.update?.tag ?? null });

/** What is known about it right now, or null when there is nothing to do any more. */
export async function factsOf(task: JobTask, st: HoloState, cves = vulnDetails): Promise<Record<string, unknown> | null> {
  if (task.kind === "updates") {
    const containers = st.hosts.flatMap((h) => h.containers).filter((c) => c.update).slice(0, 60).map(about);
    return containers.length ? { containers } : null;
  }
  const host = st.hosts.find((h) => h.id === task.host);
  if (task.kind === "alert") {
    const alerts = (host?.alerts ?? []).filter((a) => a.state === "Alerting").slice(0, 30).map((a) => ({ name: a.name, level: a.level, summary: a.summary }));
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

function ask(path: string, body: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: CONFIG.launcherSocket, path, method: "POST", headers: { "Content-Type": "application/json" }, timeout: 100_000 }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d));
      res.on("end", () => {
        let out: Record<string, unknown> = {};
        try {
          out = JSON.parse(text);
        } catch {
          // below
        }
        if (res.statusCode === 200) resolve(out);
        else reject(new JobError(res.statusCode === 429 ? 429 : 502, String(out.error ?? `launcher: HTTP ${res.statusCode}`)));
      });
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err) => reject(new JobError(502, `the launcher did not answer (${(err as NodeJS.ErrnoException).code ?? err.message})`)));
    req.end(JSON.stringify(body));
  });
}

type Row = Record<string, string | number | null>;
const GRACE_MS = 60_000;

function toJob(r: Row, sessions = snapshot().sessions): Job {
  const live = r.status === "open" && r.session ? sessions.find((s) => s.source === "registry" && s.id.startsWith(String(r.session))) : undefined;
  const status = r.status as "starting" | "open" | "failed" | "closed";
  return {
    id: Number(r.id),
    at: Number(r.at),
    user: String(r.user),
    kind: r.kind as Job["kind"],
    subject: String(r.subject),
    // open for us, but gone from the machine: it ended by itself, or by hand
    status: status === "open" && !live && Date.now() - Number(r.at) > GRACE_MS ? "ended" : status,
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

/** A restart in the middle of a launch: nobody will finish it. */
export function settleJobs(): void {
  db().prepare("UPDATE jobs SET status = 'failed', error = 'holonet restarted during the launch' WHERE status = 'starting'").run();
}

export async function launch(who: Who, body: Record<string, unknown>, site: Site): Promise<Job> {
  const task = readTask(body.task);
  if (!task) throw new JobError(400, "unknown task");
  if (!confirmed(who, `launch:${taskKey(task)}`, body.proof, site)) throw new JobError(403, "not confirmed");
  if (!launcherReady()) throw new JobError(503, "the launcher is not running");
  const facts = await factsOf(task, snapshot());
  if (!facts) throw new JobError(409, "there is nothing to do about it any more");
  const subject = subjectOf(task);
  if (jobs().some((j) => j.kind === task.kind && j.subject === subject && (j.status === "open" || j.status === "starting"))) throw new JobError(409, "there is already a session on this");
  const id = Number(db().prepare("INSERT INTO jobs (at, user, kind, subject, facts, status) VALUES (?, ?, ?, ?, ?, 'starting')").run(Date.now(), who.user, task.kind, subject, JSON.stringify(facts)).lastInsertRowid);
  audit(who.user, "job_launched", { job: id, kind: task.kind, subject });
  try {
    const { session } = await ask("/launch", { job: id, kind: task.kind, subject: `${task.kind} ${subject}`.trim(), lang: body.lang === "es" ? "es" : "en", facts });
    db().prepare("UPDATE jobs SET status = 'open', session = ? WHERE id = ?").run(String(session), id);
    notify(`Holonet: ${who.user} opened a Claude session (#${id}, ${task.kind} ${subject}).`);
  } catch (err) {
    const error = (err as Error).message;
    db().prepare("UPDATE jobs SET status = 'failed', error = ? WHERE id = ?").run(error, id);
    notify(`Holonet: ${who.user} tried to open a Claude session (#${id}, ${task.kind} ${subject}) and it failed: ${error}`);
    throw err;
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
