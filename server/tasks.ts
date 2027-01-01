// What the page may ask to be done.

import type { JobTask, MergeRef } from "../shared/types.ts";

/** Only the known shapes, always written the same way: the passkey signs this. */
export function readTask(v: unknown): JobTask | null {
  const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  const ok = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 200;
  if (o.kind === "updates") return { kind: "updates" };
  if (o.kind === "alert" && ok(o.host)) return { kind: "alert", host: o.host };
  if (o.kind === "container" && ok(o.host) && ok(o.name)) return { kind: "container", host: o.host, name: o.name };
  return null;
}
export const taskKey = (task: JobTask) => JSON.stringify(task);

/** The pull request to merge, at the commit that was on screen: the passkey signs this too. */
export function readMerge(v: unknown): MergeRef | null {
  const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  if (typeof o.repo !== "string" || !/^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(o.repo)) return null;
  if (!Number.isSafeInteger(o.number) || typeof o.head !== "string" || !/^[0-9a-f]{40,64}$/.test(o.head) || typeof o.deleteBranch !== "boolean") return null;
  if (typeof o.base !== "string" || !o.base || o.base.length > 255) return null;
  return { repo: o.repo, number: o.number as number, head: o.head, base: o.base, deleteBranch: o.deleteBranch };
}
export const mergeKey = (ref: MergeRef) => JSON.stringify(ref);
