// What is left of the plans of the AI command line tools on this machine: each
// one is asked with its own program, which knows how to log in. No prompt is
// sent, so asking costs nothing, and no credential is read here.
//
// None of the three answers is a documented interface: a program that changes
// its mind shows up as an error on its row, not as a wrong number.

import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename } from "node:path";
import { QUOTA_ENTRYPOINT } from "../shared/quotas.ts";
import type { QuotaLimit, QuotaTool } from "../shared/types.ts";

/** What one tool said, or why it did not. */
export type FoundQuota = { tool: QuotaTool; limits: QuotaLimit[] } | { tool: QuotaTool; error: string };

const TIMEOUT_MS = 30_000;
/** Asked to stop and still there after this long, it is made to. */
const GRACE_MS = 2_000;
type Json = Record<string, any>;

const share = (left: number) => Math.min(1, Math.max(0, left));
const time = (v: unknown): number | null => {
  const ms = typeof v === "number" ? v * 1000 : typeof v === "string" ? Date.parse(v) : NaN;
  return ms > 0 ? ms : null;
};
const some = (limits: QuotaLimit[]): QuotaLimit[] => {
  if (!limits.length) throw new Error("no limits in the answer");
  return limits;
};

/** Which models a limit of Claude is about: null for all, undefined when it is about something we cannot name. */
const claudeScope = (scope: Json | null | undefined): string | null | undefined => (scope ? (scope.model?.display_name ?? scope.surface?.display_name ?? undefined) : null);

/** Claude Code: the answer to a get_usage control request. */
export function readClaude(usage: Json): QuotaLimit[] {
  if (!usage.rate_limits_available) throw new Error("no plan limits: is it logged in with a subscription?");
  const hours: Record<string, number> = { session: 5, weekly: 168 };
  return some(
    ((usage.rate_limits?.limits ?? []) as Json[]).flatMap((l) => {
      const used = l.percent_precise ?? l.percent;
      const scope = claudeScope(l.scope);
      return typeof used === "number" && hours[l.group] && scope !== undefined ? [{ scope, hours: hours[l.group], left: share(1 - used / 100), resetsAt: time(l.resets_at) }] : [];
    }),
  );
}

/** Codex: the result of account/rateLimits/read. */
export function readCodex(result: Json): QuotaLimit[] {
  const all = Object.values((result.rateLimitsByLimitId ?? { codex: result.rateLimits }) as Record<string, Json | null>);
  return some(
    all.flatMap((r) =>
      [r?.primary, r?.secondary].flatMap((w: Json | null | undefined) =>
        typeof w?.usedPercent === "number" && w.windowDurationMins ? [{ scope: r!.limitName ?? null, hours: w.windowDurationMins / 60, left: share(1 - w.usedPercent / 100), resetsAt: time(w.resetsAt) }] : [],
      ),
    ),
  );
}

/** Antigravity: the output of `agy usage --json`. */
export function readAgy(out: Json): QuotaLimit[] {
  const hours: Record<string, number> = { "5h": 5, weekly: 168 };
  const groups = (out.command?.data?.groups ?? []) as Json[];
  // the field is left out when it is 0. If no limit at all has it, it may as
  // well have another name by now: better no number than a wrong one
  const named = groups.some((g) => g.buckets?.some((b: Json) => typeof b.remaining_fraction === "number"));
  const left = (b: Json): number => {
    if (typeof b.remaining_fraction === "number") return share(b.remaining_fraction);
    if (named && b.remaining_fraction === undefined) return 0;
    throw new Error("its answer does not say what is left");
  };
  return some(
    groups.flatMap((g) =>
      ((g.buckets ?? []) as Json[]).flatMap((b) =>
        hours[b.window] ? [{ scope: String(g.name ?? "").replace(/ models$/i, "") || null, hours: hours[b.window], left: left(b), resetsAt: time(b.reset_time) }] : [],
      ).sort((a, b) => a.hours - b.hours),
    ),
  );
}

/** The first line of what a program said, fit for a web page. */
const brief = (said: unknown): string => (String(said ?? "").split("\n").map((l) => l.trim()).find(Boolean) ?? "").replaceAll(homedir(), "~").slice(0, 200);
const refuse = (said: unknown): never => {
  throw new Error(brief(said) || "it refused");
};

/** Runs a program that speaks JSON lines, says `lines` to it and returns the first answer `pick` takes; then closes it. */
export function converse(cmd: string, args: string[], lines: Json[], pick: (msg: Json) => Json | undefined, opts: { cwd: string; env: NodeJS.ProcessEnv }, timeoutMs = TIMEOUT_MS): Promise<Json> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, stdio: "pipe" });
    let text = "";
    let complaint = "";
    let over = false;
    let last: NodeJS.Timeout | undefined;
    const end = (fn: () => void) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      child.stdin.end();
      // first the polite way: a wrapper has to pass it on to the real program
      if (child.kill()) last = setTimeout(() => child.kill("SIGKILL"), GRACE_MS);
      fn();
    };
    const timer = setTimeout(() => end(() => reject(new Error("it did not answer in time"))), timeoutMs);
    const read = (line: string) => {
      try {
        const msg = JSON.parse(line);
        const found = msg && typeof msg === "object" ? pick(msg) : undefined;
        if (found) end(() => resolve(found));
      } catch (err) {
        // a line that is not JSON is not for us; a refusal is
        if (!(err instanceof SyntaxError)) end(() => reject(err));
      }
    };
    child.on("error", (err) => end(() => reject(new Error((err as NodeJS.ErrnoException).code === "ENOENT" ? `${basename(cmd)} not found` : brief(err.message)))));
    child.on("close", (code) => {
      clearTimeout(last);
      if (!over) read(text); // the last line may come without its end
      end(() => reject(new Error(brief(complaint) || `it closed without an answer (${code ?? "killed"})`)));
    });
    // it may close before reading everything: "close" tells
    child.stdin.on("error", () => undefined);
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
      if (complaint.length < 2000) complaint += d;
    });
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
      text += d;
      for (let i; !over && (i = text.indexOf("\n")) >= 0; ) {
        const line = text.slice(0, i);
        text = text.slice(i + 1);
        read(line);
      }
    });
    for (const l of lines) child.stdin.write(`${JSON.stringify(l)}\n`);
  });
}

type Ask = (cmd: string, opts: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<QuotaLimit[]>;
const ASK: Record<QuotaTool, Ask> = {
  claude: async (cmd, { cwd, env }) =>
    readClaude(
      await converse(
        cmd,
        // nothing of the user's setup: no hooks, plugins, MCP servers or settings, and no transcript
        ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--safe-mode", "--setting-sources", ""],
        [{ type: "control_request", request_id: "usage", request: { subtype: "get_usage" } }],
        (m) => (m.type !== "control_response" || m.response?.request_id !== "usage" ? undefined : m.response.subtype === "success" ? m.response.response : refuse(m.response.error)),
        { cwd, env: { ...env, CLAUDE_CODE_ENTRYPOINT: QUOTA_ENTRYPOINT } },
      ),
    ),
  codex: async (cmd, opts) =>
    readCodex(
      await converse(
        cmd,
        ["app-server"],
        [{ id: 1, method: "initialize", params: { clientInfo: { name: "holonet", version: "1" } } }, { method: "initialized" }, { id: 2, method: "account/rateLimits/read" }],
        (m) => (m.error && (m.id === 1 || m.id === 2) ? refuse(m.error.message) : m.id === 2 ? m.result : undefined),
        opts,
      ),
    ),
  // its log is one more file on every run
  agy: async (cmd, opts) => readAgy(await converse(cmd, ["--log-file", "/dev/null", "usage", "--json"], [], (m) => (m.status === "SUCCESS" ? m : refuse(m.error ?? m.response)), opts)),
};

/** "claude, codex=/opt/codex" → the tools to ask, in that order, and the program of each. */
export function parseTools(value: string, claude: string): { tool: QuotaTool; cmd: string }[] {
  return value.split(",").map((s) => s.trim()).filter(Boolean).map((part) => {
    const [tool, ...path] = part.split("=");
    if (!Object.hasOwn(ASK, tool)) throw new Error(`LAUNCHER_QUOTAS: ${tool} is not one of ${Object.keys(ASK).join(", ")}`);
    return { tool: tool as QuotaTool, cmd: path.join("=") || (tool === "claude" ? claude : tool) };
  });
}

let running: Promise<FoundQuota[]> | null = null;

/** One round at a time, however many ask. */
export const quotas = (tools: ReturnType<typeof parseTools>, opts: { cwd: string; env: NodeJS.ProcessEnv }): Promise<FoundQuota[]> =>
  (running ??= Promise.all(tools.map(({ tool, cmd }) => ASK[tool](cmd, opts).then((limits) => ({ tool, limits }), (err) => ({ tool, error: (err as Error).message })))).finally(() => (running = null)));
