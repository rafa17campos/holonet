// What is left of the plans of Claude Code, Codex and Antigravity, as the
// launcher finds it. The last good answer of each is kept while it fails.

import type { FoundQuota } from "../launcher/quotas.ts";
import type { Quota } from "../shared/types.ts";
import { TooOld, ask, launcherDown, launcherReady } from "./launcher.ts";

let known: Quota[] = [];

export function mergeQuotas(prev: Quota[], found: FoundQuota[], now: number): Quota[] {
  return found.map((f) => {
    if ("limits" in f) return { tool: f.tool, limits: f.limits, at: now, error: null };
    const old = prev.find((q) => q.tool === f.tool);
    return { tool: f.tool, limits: old?.limits ?? [], at: old?.at ?? null, error: f.error };
  });
}

/** Failing for less than this is told on its row only: the next try may be good. One that never answered does not get it. */
const PATIENCE_MS = 12 * 60_000;

/** "codex: not logged in", for each tool with nothing recent to show. */
export const silentTools = (list: Quota[], now: number): string[] => list.filter((q) => q.error && now - (q.at ?? -Infinity) > PATIENCE_MS).map((q) => `${q.tool}: ${q.error}`);

/**
 * Which tools do not answer; null when there is nobody to ask. Throws if the
 * launcher does not answer. Stopped, or too old to know, the last numbers stay
 * with that on their rows, and the source that fails is the launcher's own.
 */
export async function refreshQuotas(): Promise<string[] | null> {
  const now = Date.now();
  if (!launcherReady()) {
    known = launcherDown() ? known.map((q) => ({ ...q, error: "the launcher is not running" })) : [];
    return known.length ? [] : null;
  }
  try {
    known = mergeQuotas(known, (await ask("/quotas")).quotas as FoundQuota[], now);
    return known.length ? silentTools(known, now) : null;
  } catch (err) {
    const error = (err as Error).message;
    known = known.map((q) => ({ ...q, error }));
    if (err instanceof TooOld) return known.length ? [] : null;
    throw err;
  }
}

/** What a window had left says nothing once it has started again. */
export const quotaList = (now = Date.now(), list = known): Quota[] =>
  list.map((q) => ({ ...q, limits: q.limits.map((l) => (l.resetsAt !== null && l.resetsAt <= now ? { ...l, left: null, resetsAt: null } : l)) }));
