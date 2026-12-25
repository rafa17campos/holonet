// The git worktrees of the repositories on this machine: Claude Code makes one
// per session and leaves it there, and each can hold its own node_modules.
// Only looks: nothing here changes a repository or removes anything.

import { execFile } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";

export interface FoundWorktree {
  repo: string;
  /** "owner/name" when its origin is on GitHub. */
  slug: string | null;
  path: string;
  branch: string | null;
  head: string;
  /** What deleting it would free. */
  mb: number;
  /** Last time a file in it changed or git was used (epoch ms). */
  usedAt: number | null;
  /** Files changed or new, not committed. */
  dirty: number;
  /** Commits that are nowhere else: not on a remote, not in the main checkout. */
  own: number;
  locked: boolean;
}

const run = promisify(execFile);
const OPTIONS = { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 };
// no locks: a session may be using git in there right now
const git = async (dir: string, ...args: string[]) => gitWith({}, dir, ...args);
const gitWith = async (env: Record<string, string>, dir: string, ...args: string[]) =>
  (await run("git", ["-C", dir, "-c", "core.fsmonitor=false", ...args], { ...OPTIONS, env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", ...env } })).stdout;

/**
 * `git status` runs the filters (git-lfs and the like) of the repository's own
 * config to compare files. Only looking must not run anything: they are blanked,
 * and at worst a file counts as changed. As variables, since a name can have "=".
 */
export async function withoutFilters(dir: string): Promise<Record<string, string>> {
  const names = await git(dir, "config", "--name-only", "-z", "--get-regexp", "^filter\\.").catch(() => ""); // none: it fails
  const keys = [...new Set(names.split("\0").filter(Boolean).map((k) => k.slice(0, k.lastIndexOf("."))))];
  const pairs = keys.flatMap((k) => [[`${k}.clean`, ""], [`${k}.process`, ""], [`${k}.required`, "false"]]);
  return Object.fromEntries([["GIT_CONFIG_COUNT", String(pairs.length)], ...pairs.flatMap(([k, v], i) => [[`GIT_CONFIG_KEY_${i}`, k], [`GIT_CONFIG_VALUE_${i}`, v]])]);
}

const isDir = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** The repositories in a list of folders: the folder itself, or the ones right below it. A linked worktree has a `.git` file, not a folder. */
export function reposIn(folders: string[]): string[] {
  const out = new Set<string>();
  for (const folder of folders) {
    if (isDir(join(folder, ".git"))) out.add(resolve(folder));
    else if (isDir(folder)) for (const name of readdirSync(folder)) if (isDir(join(folder, name, ".git"))) out.add(resolve(folder, name));
  }
  return [...out].sort();
}

/** `git worktree list --porcelain -z`: lines end in NUL, records in two. The first one is the main checkout. */
export function parseList(text: string): Record<string, string>[] {
  return text
    .split("\0\0")
    .filter(Boolean)
    .map((record) => Object.fromEntries(record.split("\0").filter(Boolean).map((line) => {
      const i = line.indexOf(" ");
      return i < 0 ? [line, ""] : [line.slice(0, i), line.slice(i + 1)];
    })));
}

export const slugOf = (url: string): string | null => url.trim().match(/github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1] ?? null;

function lastGit(path: string): number {
  try {
    const gitDir = resolve(path, readFileSync(join(path, ".git"), "utf8").replace(/^gitdir:\s*/, "").trim());
    const at = ["index", "HEAD", "logs/HEAD"].map((f) => statSync(join(gitDir, f), { throwIfNoEntry: false })?.mtimeMs ?? 0);
    return Math.round(Math.max(...at));
  } catch {
    return 0;
  }
}

/**
 * What deleting it would free and when a file last changed. Files hard-linked
 * from somewhere else (uv and pnpm do that with their cache) free nothing.
 */
async function measure(path: string): Promise<{ mb: number; at: number }> {
  // find answers and still fails when a file goes away meanwhile
  const out = await run("nice", ["-n", "19", "find", path, "-xdev", "-type", "f", "-links", "1", "-printf", "%b %T@\\n"], OPTIONS).then((r) => r.stdout, (err: { stdout?: string }) => err.stdout ?? "");
  let blocks = 0;
  let at = 0;
  for (const line of out.split("\n")) {
    const [size, changed] = line.split(" ");
    blocks += Number(size) || 0;
    at = Math.max(at, Number(changed) || 0);
  }
  return { mb: Math.round(blocks / 2048), at: Math.round(at * 1000) };
}

async function inRepo(repo: string): Promise<FoundWorktree[]> {
  const [main, ...linked] = parseList(await git(repo, "worktree", "list", "--porcelain", "-z"));
  const there = linked.filter((w) => w.worktree && w.HEAD && !("prunable" in w) && isDir(w.worktree));
  if (!there.length) return [];
  const slug = await git(repo, "remote", "get-url", "origin").then(slugOf, () => null);
  const out: FoundWorktree[] = [];
  for (const w of there) {
    const status = await gitWith(await withoutFilters(w.worktree), w.worktree, "status", "--porcelain", "-z");
    const own = await git(w.worktree, "rev-list", "--count", "HEAD", "--not", "--remotes", ...(main?.HEAD ? [main.HEAD] : []));
    const { mb, at } = await measure(w.worktree);
    out.push({
      repo: basename(repo),
      slug,
      path: w.worktree,
      branch: w.branch?.replace(/^refs\/heads\//, "") ?? null,
      head: w.HEAD,
      mb,
      // a clock ahead of ours is not the future
      usedAt: Math.min(Date.now(), Math.max(at, lastGit(w.worktree))) || null,
      dirty: status.split("\0").filter((l) => /^.. /.test(l)).length,
      own: Number(own) || 0,
      locked: "locked" in w,
    });
  }
  return out;
}

let running: Promise<FoundWorktree[]> | null = null;

/** One look at a time, however many ask. A repository that fails is left out. */
export function worktrees(folders: string[]): Promise<FoundWorktree[]> {
  return (running ??= (async () => {
    const out: FoundWorktree[] = [];
    for (const repo of reposIn(folders)) {
      try {
        out.push(...(await inRepo(repo)));
      } catch (err) {
        console.error(`worktrees of ${repo}: ${(err as Error).message.split("\n")[0]}`);
      }
    }
    return out;
  })().finally(() => (running = null)));
}
