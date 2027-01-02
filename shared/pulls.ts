// Which open pull requests need the person.

import type { HoloState, OpenPull } from "./types.ts";

/** Is a session busy with it? */
const atWork = (p: OpenPull, st: Pick<HoloState, "sessions">) => st.sessions.some((s) => s.state === "busy" && s.pr?.url === p.url);

/**
 * The ones no session is at work on and only you can move: red, in conflict,
 * or green and waiting to be merged.
 */
export function waitingPulls(st: Pick<HoloState, "pulls" | "sessions">): OpenPull[] {
  return st.pulls.filter((p) => !p.draft && !atWork(p, st) && (p.checks === "fail" || p.conflict || isReady(p)));
}
/** Green: only the merge is missing, and nobody has asked for it. */
export const isReady = (p: OpenPull) => !p.merging && !p.draft && !p.conflict && p.checks === "ok";
/** Does merging into this branch go to production? `deploys` as in MergeRules. */
export const deploysFrom = (deploys: string[], p: Pick<OpenPull, "repo" | "base">) =>
  deploys.some((d) => {
    const [repo, branch = "main"] = d.split("#");
    return repo.toLowerCase() === p.repo.toLowerCase() && branch === p.base;
  });
/** Ready, nobody at work on it, and the launcher may merge it. */
export const canMerge = (p: OpenPull, st: Pick<HoloState, "sessions">) => p.merge !== null && isReady(p) && !atWork(p, st);
