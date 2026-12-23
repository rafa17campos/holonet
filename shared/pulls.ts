// Which open pull requests need the person.

import type { HoloState, OpenPull } from "./types.ts";

/**
 * The ones no session is at work on and only you can move: red, in conflict,
 * or green and waiting to be merged.
 */
export function waitingPulls(st: Pick<HoloState, "pulls" | "sessions">): OpenPull[] {
  const atWork = new Set(st.sessions.filter((s) => s.state === "busy" && s.pr).map((s) => s.pr!.url));
  return st.pulls.filter((p) => !p.draft && !atWork.has(p.url) && (p.checks === "fail" || p.conflict || isReady(p)));
}
/** Green: only the merge is missing. */
export const isReady = (p: OpenPull) => !p.draft && !p.conflict && p.checks === "ok";
