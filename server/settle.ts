// What was asked of the launcher and nobody said the end of (a merge, a launch):
// for how long it is looked into, how often, and which merges are still in it.

import type { Merged } from "../shared/types.ts";
import { db } from "./db.ts";

/** Nobody has been able to say for this long how something went: it stays unknown. */
export const GIVE_UP_MS = 3600_000;
/** In GitHub's queue, and GitHub saying so, it is followed for this long since it was asked for. */
export const QUEUE_MS = 86400_000;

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

export interface MergeRow {
  id: number;
  at: number;
  user: string;
  ref: string;
  title: string;
  url: string;
  status: "asked" | "merged" | "failed" | "unknown";
  branch: Merged["branch"] | null;
  error: string | null;
  settle_at: number | null;
  sure: number;
}
/** The ones nobody has said the end of, whether anybody is still waiting for the launcher or not. */
export const unsettledMerges = () => db().prepare("SELECT * FROM merges WHERE status = 'asked'").all() as unknown as MergeRow[];
