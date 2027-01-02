// The git worktrees left on this machine, as the launcher finds them, with the
// session and the pull request each one was for.

import type { FoundWorktree } from "../launcher/worktrees.ts";
import type { Session, Worktree } from "../shared/types.ts";
import { CONFIG } from "./config.ts";
import { type BranchPr, branchPrs, githubOn } from "./github.ts";
import { ask, launcherDown, launcherReady } from "./launcher.ts";
import { cwdOf, lastSessionIn } from "./sessions.ts";

/** Untouched for less than this, somebody may still be at it. */
const QUIET_MS = 3 * 86400_000;
/** What was said longer ago than this (three rounds and a bit) is not known any more. */
const KEEP_MS = 3.5 * CONFIG.worktreesRefreshMs;

interface Known {
  found: FoundWorktree;
  /** Null when it has none, undefined when nobody has said. */
  pr: BranchPr | null | undefined;
  /** When GitHub said so; Infinity when there is nobody to ask. */
  prAt: number;
  /** The last conversation held in it. */
  last: { name: string; at: number } | null;
}
let known: Known[] = [];
/** When the launcher last listed them. */
let listedAt = 0;

/** It works in that folder, or was told to from another one. */
export function worksIn(path: string, s: Pick<Session, "mission" | "lastPrompt">, cwd: string | null): boolean {
  if (cwd !== null && (cwd === path || cwd.startsWith(`${path}/`))) return true;
  const named = new RegExp(`${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`);
  return named.test(s.mission ?? "") || named.test(s.lastPrompt ?? "");
}

/**
 * Nothing would be lost without it: nobody is in it, nothing is uncommitted, its
 * commits are somewhere else and its pull request, if any, is over. Not knowing
 * whether it has one is not enough.
 */
export function isSpare({ found: f, pr }: Pick<Known, "found" | "pr">, usedAt: number | null, live: boolean, now: number): boolean {
  if (live || f.locked || f.dirty || (usedAt !== null && now - usedAt < QUIET_MS)) return false;
  if (pr === undefined || pr?.state === "open" || pr?.state === "draft") return false;
  return f.own === 0 || (pr?.state === "merged" && pr.head === f.head);
}

export async function refreshWorktrees(now = Date.now()): Promise<void> {
  if (!launcherReady()) {
    // stopped, they are still there; never set up, there are none to tell of
    if (!launcherDown()) known = [];
    return;
  }
  const list = (await ask("/worktrees")).worktrees as FoundWorktree[];
  let token = false;
  try {
    token = githubOn();
  } catch {
    // a file that cannot be read: the source of GitHub says so
  }
  const prs = token ? await branchPrs(list.flatMap((f) => (f.slug && f.branch ? [{ slug: f.slug, branch: f.branch }] : []))) : new Map<string, BranchPr | null>();
  const prOf = (f: FoundWorktree): Pick<Known, "pr" | "prAt"> => {
    if (!f.slug || !f.branch) return { pr: null, prAt: Infinity };
    const said = prs.get(`${f.slug}#${f.branch}`);
    if (said !== undefined) return { pr: said, prAt: now };
    // GitHub not answering is not "it has none"; what it said last holds for a while
    const old = token ? known.find((k) => k.found.path === f.path && k.found.branch === f.branch) : undefined;
    return { pr: old?.pr, prAt: old?.prAt ?? 0 };
  };
  known = list.map((found) => ({ found, ...prOf(found), last: lastSessionIn(found.path) }));
  listedAt = now;
}

export function worktreeList(sessions: Session[], now = Date.now()): Worktree[] {
  return known
    .map(({ found: f, pr: said, prAt, last }): Worktree => {
      // by the last listing: with the launcher stopped nobody asks GitHub either, and what it said then still goes with the rest
      const pr = listedAt - prAt < KEEP_MS ? said : undefined;
      const live = sessions.find((s) => worksIn(f.path, s, cwdOf(s.key)));
      const usedAt = Math.max(f.usedAt ?? 0, last?.at ?? 0) || null;
      return {
        repo: f.repo,
        path: f.path.replace(/^\/(?:home|Users)\/[^/]+/, "~"),
        branch: f.branch,
        title: live?.name ?? last?.name ?? null,
        session: live?.key ?? null,
        pr: pr ? { number: pr.number, url: pr.url, repo: f.slug!, state: pr.state } : null,
        ...(pr === undefined ? { prUnknown: true } : {}),
        mb: f.mb,
        usedAt,
        dirty: f.dirty,
        own: pr?.state === "merged" && pr.head === f.head ? 0 : f.own,
        locked: f.locked,
        spare: now - listedAt < KEEP_MS && isSpare({ found: f, pr }, usedAt, Boolean(live), now),
      };
    })
    .sort((a, b) => Number(b.spare) - Number(a.spare) || b.mb - a.mb);
}
