// What is left of the plans of the AI tools: what the launcher, the server and
// the browser agree on.

import type { Quota, QuotaLimit } from "./types.ts";

/** Marks the session Claude Code registers while the launcher asks it, for the server to look past it. */
export const QUOTA_ENTRYPOINT = "holonet-quota";

/** Orange from a quarter left, red (and worth a chip) from a tenth. */
export const quotaLevel = (left: number | null): "" | "warn" | "crit" => (left === null ? "" : left <= 0.1 ? "crit" : left <= 0.25 ? "warn" : "");

/** What would be left by now, spending the same every hour until it starts again; null when that is not known. */
export const quotaPace = (l: QuotaLimit, now: number): number | null => (l.resetsAt === null ? null : Math.min(1, Math.max(0, (l.resetsAt - now) / (l.hours * 3600_000))));

/** The limits about to run out, or already out. */
export const lowQuotas = (list: Quota[]): { quota: Quota; limit: QuotaLimit }[] =>
  list.flatMap((quota) => quota.limits.filter((l) => quotaLevel(l.left) === "crit").map((limit) => ({ quota, limit })));
