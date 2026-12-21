// Event log rules shared by the server (which keeps the log) and the web
// client (which applies the new events it is sent).

import type { HoloEvent } from "./types.ts";

export const MAX_EVENTS = 150;
/** Session events are frequent; they get their own share so they cannot push infra events out. */
export const MAX_SESSION_EVENTS = 50;

/** A new vulnerability database moves the counts of many images at once: same treatment. */
export const MAX_VULN_EVENTS = 30;

/** Newest first, at most MAX_EVENTS; session and CVE events have their own caps. */
export function trimEvents(list: HoloEvent[]): HoloEvent[] {
  let sessionCount = 0;
  let vulnCount = 0;
  const out: HoloEvent[] = [];
  for (const e of list) {
    if (e.kind.startsWith("session_") && ++sessionCount > MAX_SESSION_EVENTS) continue;
    if (e.kind.startsWith("vulns_") && ++vulnCount > MAX_VULN_EVENTS) continue;
    out.push(e);
    if (out.length >= MAX_EVENTS) break;
  }
  return out;
}

export const sameEvent = (a: HoloEvent, b: HoloEvent) => a.at === b.at && a.kind === b.kind && a.subject === b.subject && a.host === b.host;
