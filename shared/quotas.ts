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

/**
 * What can be spent together: each group of models, with the limits that name
 * none, which are taken to be shared by all (a tool that had them apart would
 * show less than it has, never more).
 */
const plansOf = (q: Quota): { scope: string | null; limits: QuotaLimit[]; left: number }[] =>
  [...new Set(q.limits.map((l) => l.scope))].map((scope) => {
    const limits = q.limits.filter((l) => l.scope === null || l.scope === scope);
    return { scope, limits, left: Math.min(...limits.map((l) => l.left ?? 1)) };
  });

/** Where the fuel is: the tanks hold what is left of the short windows (5 hours), the store what is left of the long ones (the week). Either can stop a tool. */
export const FUEL_PLACES = ["tanks", "store"] as const;
export type FuelPlace = (typeof FUEL_PLACES)[number];
/** Longer windows than this are for the store. */
export const TANK_HOURS = 48;

/** A level: what a group of models (null: the whole tool) has left of its tightest limit in one of the places, and the window of that limit. */
export interface Fuel {
  scope: string | null;
  left: number;
  hours: number;
}

/**
 * The fuel of a tool in one of the places: one level, or one for each group of
 * models when the tool has no limit for all of them; none when it has no such
 * limit or never said. The limit of a single model is not the tool's.
 */
export function fuelOf(q: Quota, place: FuelPlace): Fuel[] {
  const whole = q.limits.some((l) => l.scope === null);
  return plansOf({ ...q, limits: q.limits.filter((l) => (l.hours > TANK_HOURS) === (place === "store")) })
    .filter((p) => !whole || p.scope === null)
    .map(({ scope, limits, left }) => ({ scope, left, hours: limits.find((l) => (l.left ?? 1) === left)!.hours }));
}

/** What goes up by less than this was not filled: the reading moved. */
const REFUEL_AT = 0.05;

/** True when a level is clearly higher than in the reading before: one of its limits started again. */
export const refilled = (before: Fuel[], now: Fuel[]): boolean =>
  now.some((f) => {
    const was = before.find((b) => b.scope === f.scope);
    return was !== undefined && f.left - was.left >= REFUEL_AT;
  });

/**
 * Who should get the next job: of the tools with room now (none of their limits
 * in orange), the one with the most hours of even spending to spare on its
 * longest limit, which would go to waste. Null without two tools to choose
 * from, or when none has room.
 */
export function nextJob(list: Quota[], now: number): { quota: Quota; limit: QuotaLimit } | null {
  const known = list.filter((q) => !q.error && q.limits.length);
  if (known.length < 2) return null;
  // a limit that has not started counting, or that just started again, loses nothing by waiting
  const spare = (l: QuotaLimit) => (l.resetsAt === null || l.resetsAt <= now ? 0 : ((l.left ?? 1) - quotaPace(l, now)!) * l.hours);
  const options = known.flatMap((quota) =>
    plansOf(quota).filter((p) => quotaLevel(p.left) === "").map((p) => {
      const longest = Math.max(...p.limits.map((l) => l.hours));
      const limit = p.limits.filter((l) => l.hours === longest).reduce((a, b) => (spare(b) < spare(a) ? b : a));
      return { quota, limit, left: p.left, spare: spare(limit) };
    }),
  );
  const [best] = options.sort((a, b) => b.spare - a.spare || b.left - a.left);
  return best ? { quota: best.quota, limit: best.limit } : null;
}
