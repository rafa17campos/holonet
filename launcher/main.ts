// The launcher: opens Claude Code sessions on this machine for holonet, which
// runs in a container and cannot. Optional; without it there is no button.
//
// - Listens on a Unix socket only, in a folder of its own (mode 700): whoever
//   can reach it is already this user, or a container given that folder.
// - Takes a kind of task and its facts, never a prompt or a command.
// - Sessions run in the permission mode set here (manual unless told), never in
//   the default of this machine, and have Remote Control on, so they are
//   answered from claude.ai or the phone. bypassPermissions is refused: the
//   text of an alert comes from outside.
// - holonet asks for a passkey before each launch; the limits here are for
//   when something goes wrong there.
// - Things are done one at a time. Each says until when holonet waits for it:
//   what is still in the queue by then is dropped, not done behind its back.
//
// It can also merge pull requests and, if asked, delete their branch, only in the
// repositories of the owners set here and only what GitHub calls ready
// (merge.ts), with the GitHub CLI and its login. The passkey is checked by
// holonet, not here: whoever reaches the socket can ask for a merge, and the
// owners, the forks left out and the limit per hour are what bounds it.
//
// It also tells which git worktrees were left on this machine and what is left
// of the plans of the AI tools installed here, and only tells.
//
// Configuration, all in the environment (see deploy/launcher.env.example):
//   LAUNCHER_WORKDIR    folder the sessions open in (Claude must trust it) [required]
//   LAUNCHER_DIR        folder of the socket [~/.local/state/holonet-launcher]
//   LAUNCHER_CLAUDE     the claude program [~/.local/bin/claude]
//   LAUNCHER_TEMPLATES  folder with templates that replace the ones here
//   LAUNCHER_MODEL      model of the sessions [Claude Code's default]
//   LAUNCHER_PERMISSION_MODE  manual, auto, acceptEdits, dontAsk or plan [manual]
//   LAUNCHER_MAX_OPEN   sessions open at once [3]
//   LAUNCHER_MAX_HOUR   launches per hour [10]
//   LAUNCHER_REPOS      folders with git repositories, separated by ":", to list
//                       their worktrees [none]
//   LAUNCHER_QUOTAS     tools to ask what is left of their plan, separated by ",":
//                       claude, codex and agy, each with =/path/to/it if it is
//                       not in PATH [none]
//   LAUNCHER_MERGE      GitHub users, separated by ",", in whose repositories it
//                       may merge (holonet only lists those of its token's user) [none]
//   LAUNCHER_MERGE_FORKS  1 to merge also pull requests that come from a fork,
//                       which anybody can open [0]
//   LAUNCHER_MAX_MERGES merges per hour [10]
//   LAUNCHER_DEPLOYS    repositories where a merge goes to production, for the page
//                       to say so, separated by ",": owner/name when it is into main,
//                       owner/name#branch otherwise [none]
//   LAUNCHER_GH         the gh program [gh]
//   CLAUDE_CONFIG_DIR   passed on to Claude Code

import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, statSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { merge, NOT_KNOWN, NotMerged, parseRules, said, tooLate } from "./merge.ts";
import { promptFor } from "./prompt.ts";
import { parseTools, quotas } from "./quotas.ts";
import { worktrees } from "./worktrees.ts";

const env = process.env;
const WORKDIR = env.LAUNCHER_WORKDIR ?? "";
const DIR = env.LAUNCHER_DIR ?? join(homedir(), ".local/state/holonet-launcher");
const CLAUDE = env.LAUNCHER_CLAUDE ?? join(homedir(), ".local/bin/claude");
const TEMPLATES = [...(env.LAUNCHER_TEMPLATES ? [env.LAUNCHER_TEMPLATES] : []), join(import.meta.dirname, "templates")];
const REPOS = (env.LAUNCHER_REPOS ?? "").split(":").filter(Boolean);
const MODES = ["manual", "auto", "acceptEdits", "dontAsk", "plan"];
const MODE = env.LAUNCHER_PERMISSION_MODE || "manual";
const MAX_OPEN = Number(env.LAUNCHER_MAX_OPEN ?? 3);
const MAX_HOUR = Number(env.LAUNCHER_MAX_HOUR ?? 10);
const MAX_MERGES = Number(env.LAUNCHER_MAX_MERGES ?? 10);
/** How our sessions are told apart from the ones a person opened. */
const PREFIX = "holonet #";

const run = promisify(execFile);
// only what Claude Code needs: nothing of this process leaks into the sessions
const CLEAN = Object.fromEntries(["HOME", "USER", "LOGNAME", "SHELL", "LANG", "PATH", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "CLAUDE_CONFIG_DIR"].flatMap((k) => (env[k] ? [[k, env[k]!]] : [])));
const claude = (args: string[]) => run(CLAUDE, args, { cwd: WORKDIR, env: CLEAN, timeout: 45_000, maxBuffer: 4 * 1024 * 1024 });

interface Agent {
  id?: string;
  name?: string;
  kind?: string;
  startedAt?: number;
}
/** The sessions this launcher opened that are still there. */
async function ours(): Promise<Agent[]> {
  const list = JSON.parse((await claude(["agents", "--json"])).stdout) as Agent[];
  return list.filter((a) => a.kind === "background" && a.name?.startsWith(PREFIX) && a.id);
}

class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

let launches: number[] = [];

async function launch(body: Record<string, unknown>): Promise<{ session: string }> {
  let prompt: string;
  try {
    prompt = promptFor(body.kind, body.lang, body.facts, TEMPLATES);
  } catch (err) {
    throw new Refused(400, (err as Error).message);
  }
  const subject = String(body.subject ?? "").replace(/[^\p{L}\p{N} ._:\/()-]/gu, "").slice(0, 60);
  if (!Number.isSafeInteger(body.job)) throw new Refused(400, "no job number");
  const name = `${PREFIX}${body.job} ${subject}`.trim();
  const now = Date.now();
  launches = launches.filter((t) => t > now - 3600_000);
  if (launches.length >= MAX_HOUR) throw new Refused(429, `already ${MAX_HOUR} launches in the last hour`);
  if ((await ours()).length >= MAX_OPEN) throw new Refused(429, `already ${MAX_OPEN} sessions open: close one first`);
  if (tooLate(body)) throw new Refused(503, "Claude Code took too long to answer: nothing was opened");
  launches.push(now);
  const notKnown = (err: unknown) => new Refused(NOT_KNOWN, `it may be open: ${said(err)}`);
  await claude(["--bg", "--permission-mode", MODE, "--remote-control", name, "--name", name, ...(env.LAUNCHER_MODEL ? ["--model", env.LAUNCHER_MODEL] : []), prompt]).catch((err) => {
    const { killed, signal } = err as { killed?: boolean; signal?: string | null };
    throw killed || signal ? notKnown(err) : err;
  });
  const session = (await ours().catch((err) => Promise.reject(notKnown(err)))).find((a) => a.name === name && (a.startedAt ?? now) >= now - 5000)?.id;
  if (!session) throw notKnown(new Error("it is not among the sessions of Claude Code yet"));
  console.log(`opened ${session}: ${name}`);
  return { session };
}

async function stop(body: Record<string, unknown>): Promise<{ stopped: boolean }> {
  const found = (await ours()).find((a) => a.id === body.session);
  if (!found) return { stopped: false };
  await claude(["stop", found.id!]);
  console.log(`stopped ${found.id}: ${found.name}`);
  return { stopped: true };
}

/** The sessions opened here, with the number of the task each one is for. */
const opened = async () => (await ours()).map((a) => ({ id: a.id, job: Number(a.name!.slice(PREFIX.length).split(" ")[0]), at: a.startedAt ?? null }));

async function read(req: IncomingMessage): Promise<Record<string, unknown>> {
  let text = "";
  for await (const chunk of req) if ((text += chunk).length > 64 * 1024) throw new Refused(413, "too large");
  try {
    const body = JSON.parse(text);
    if (typeof body === "object" && body !== null) return body;
  } catch {
    // below
  }
  throw new Refused(400, "bad json");
}

// one at a time: the limits are counted before each launch
let queue: Promise<unknown> = Promise.resolve();
const inTurn = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = queue.then(fn);
  queue = next.catch(() => undefined);
  return next;
};

let tools: ReturnType<typeof parseTools>;
let rules: ReturnType<typeof parseRules>;
try {
  rules = parseRules(env.LAUNCHER_MERGE ?? "", env.LAUNCHER_DEPLOYS ?? "", env.LAUNCHER_MERGE_FORKS);
  if (!Number.isSafeInteger(MAX_MERGES) || MAX_MERGES < 0) throw new Error("LAUNCHER_MAX_MERGES: not a number");
  tools = parseTools(env.LAUNCHER_QUOTAS ?? "", CLAUDE);
} catch (err) {
  console.error((err as Error).message);
  process.exit(2);
}

let merges: number[] = [];

async function mergeOne(body: Record<string, unknown>) {
  // only the ones that get as far as merging count
  const start = () => {
    const now = Date.now();
    merges = merges.filter((t) => t > now - 3600_000);
    if (merges.length >= MAX_MERGES) throw new Refused(429, `already ${MAX_MERGES} merges in the last hour`);
    merges.push(now);
  };
  // in our own folder: gh must not take any repository there for the one meant
  const done = await merge(body, rules, { path: env.LAUNCHER_GH ?? "gh", cwd: DIR, env: CLEAN, start });
  console.log(`merged ${body.repo} #${body.number} at ${body.head}, branch: ${done.branch}`);
  return done;
}
const WORK: Record<string, (body: Record<string, unknown>) => Promise<unknown>> = { "/launch": launch, "/stop": stop, "/merge": mergeOne };

const server = createServer((req, res) => {
  const answer = (status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  if (req.method === "GET" && req.url === "/worktrees") {
    // not in turn: it takes a while and has nothing to do with the sessions
    return void worktrees(REPOS).then((list) => answer(200, { worktrees: list }), (err) => answer(502, { error: (err as Error).message }));
  }
  // in our own folder: it is about the account, not about any project
  if (req.method === "GET" && req.url === "/quotas") return void quotas(tools, { cwd: DIR, env: CLEAN }).then((list) => answer(200, { quotas: list }));
  // it also says that what is asked too late is dropped: older ones did not do it
  if (req.method === "GET" && req.url === "/merge") return void answer(200, { ...rules, deadlines: true });
  // not in turn: it is asked for when something in the queue takes too long
  if (req.method === "GET" && req.url === "/sessions") return void opened().then((list) => answer(200, { sessions: list }), (err) => answer(502, { error: said(err) }));
  const work = req.method === "POST" && Object.hasOwn(WORK, req.url ?? "") ? WORK[req.url!] : null;
  if (!work) return void answer(404, { error: "not found" });
  read(req)
    .then((body) =>
      inTurn(() => {
        if (tooLate(body)) throw new Refused(503, "it waited too long for its turn: nothing was done");
        return work(body);
      }),
    )
    .then((out) => answer(200, out))
    .catch((err) => {
      if (err instanceof Refused || err instanceof NotMerged) return answer(err.status, { error: err.message });
      console.error(`${req.url} failed: ${said(err)}`);
      answer(502, { error: said(err) });
    });
});

if (!WORKDIR || !statSync(WORKDIR, { throwIfNoEntry: false })?.isDirectory()) {
  console.error("LAUNCHER_WORKDIR must be a folder Claude Code already trusts");
  process.exit(2);
}
if (!MODES.includes(MODE)) {
  console.error(`LAUNCHER_PERMISSION_MODE must be one of: ${MODES.join(", ")}`);
  process.exit(2);
}
mkdirSync(DIR, { recursive: true, mode: 0o700 });
chmodSync(DIR, 0o700);
const socket = join(DIR, "launcher.sock");
rmSync(socket, { force: true });
process.umask(0o177);
server.listen(socket, () => {
  process.umask(0o077);
  console.log(`holonet launcher on ${socket}, sessions in ${WORKDIR}, permission mode ${MODE}`);
});
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => {
  rmSync(socket, { force: true });
  process.exit(0);
});
