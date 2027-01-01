// The git worktrees left on this machine, as the launcher finds them, with the
// session and the pull request each one was for.

import type { FoundWorktree } from "../launcher/worktrees.ts";
import type { Session, Worktree } from "../shared/types.ts";
import { type BranchPr, branchPrs } from "./github.ts";
import { ask, launcherReady } from "./launcher.ts";
import { cwdOf, lastSessionIn } from "./sessions.ts";

/** Untouched for less than this, somebody may still be at it. */
const QUIET_MS = 3 * 86400_000;

interface Known {
  found: FoundWorktree;
  /** Null when it has none, undefined when nobody has said. */
  pr: BranchPr | null | undefined;
  /** The last conversation held in it. */
  last: { name: string; at: number } | null;
}
let known: Known[] = [];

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

export async function refreshWorktrees(): Promise<void> {
  if (!launcherReady()) {
    known = [];
    return;
  }
  const list = (await ask("/worktrees")).worktrees as FoundWorktree[];
  const prs = await branchPrs(list.flatMap((f) => (f.slug && f.branch ? [{ slug: f.slug, branch: f.branch }] : []))).catch((err) => {
    console.error("pull requests of the worktrees:", (err as Error).message);
    return new Map<string, BranchPr | null>();
  });
  const prOf = (f: FoundWorktree): Known["pr"] => {
    if (!f.slug || !f.branch) return null;
    const said = prs.get(`${f.slug}#${f.branch}`);
    // GitHub not answering is not "it has none"
    return said !== undefined ? said : known.find((k) => k.found.path === f.path && k.found.branch === f.branch)?.pr;
  };
  known = list.map((found) => ({
    found,
    pr: prOf(found),
    last: lastSessionIn(found.path),
  }));
}

export function worktreeList(sessions: Session[], now = Date.now()): Worktree[] {
  return known
    .map(({ found: f, pr, last }): Worktree => {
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
        spare: isSpare({ found: f, pr }, usedAt, Boolean(live), now),
      };
    })
    .sort((a, b) => Number(b.spare) - Number(a.spare) || b.mb - a.mb);
}
