// What is left of the plans of Claude Code, Codex and Antigravity, as the
// launcher finds it. The last good answer of each is kept while it fails.

import type { FoundQuota } from "../launcher/quotas.ts";
import type { Quota } from "../shared/types.ts";
import { ask, launcherReady } from "./launcher.ts";

let known: Quota[] = [];

export function mergeQuotas(prev: Quota[], found: FoundQuota[], now: number): Quota[] {
  return found.map((f) => {
    if ("limits" in f) return { tool: f.tool, limits: f.limits, at: now, error: null };
    const old = prev.find((q) => q.tool === f.tool);
    return { tool: f.tool, limits: old?.limits ?? [], at: old?.at ?? null, error: f.error };
  });
}

export async function refreshQuotas(): Promise<void> {
  if (!launcherReady()) {
    known = [];
    return;
  }
  try {
    known = mergeQuotas(known, (await ask("/quotas")).quotas as FoundQuota[], Date.now());
  } catch (err) {
    known = known.map((q) => ({ ...q, error: (err as Error).message }));
    throw err;
  }
}

/** A window that has started again since it was read says nothing any more. */
export const quotaList = (now = Date.now(), list = known): Quota[] => list.map((q) => ({ ...q, limits: q.limits.filter((l) => l.resetsAt === null || l.resetsAt > now) }));
