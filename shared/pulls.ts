// Which open pull requests need the person.

import type { HoloState, OpenPull } from "./types.ts";

/**
 * The ones only you can move: red or in conflict with no session at work on
 * it, or an update from a bot that is green and waits to be merged.
 */
export function waitingPulls(st: Pick<HoloState, "pulls" | "sessions">): OpenPull[] {
  const atWork = new Set(st.sessions.filter((s) => s.state === "busy" && s.pr).map((s) => s.pr!.url));
  return st.pulls.filter((p) => !p.draft && !atWork.has(p.url) && (p.checks === "fail" || p.conflict || isReady(p)));
}
/** An update from a bot, green: only the merge is missing. */
export const isReady = (p: OpenPull) => p.bot && !p.draft && !p.conflict && p.checks === "ok";
