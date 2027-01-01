// The log as the panel and the console tell it: runs of the same thing in one
// line, and what each line is about.

import type { HoloEvent, HoloState } from "../../shared/types.ts";

export type LogGroup = "sessions" | "droids" | "web";

export const eventGroup = (e: HoloEvent): LogGroup =>
  e.kind.startsWith("session_") ? "sessions"
  : e.kind.startsWith("container_") || e.kind === "update_available" || e.kind.startsWith("vulns_") ? "droids"
  : "web";

export interface Folded {
  e: HoloEvent;
  n: number;
  from: number;
  also: string[];
}

/** Folds a run of the same thing flapping (down/up/down…) into one line. */
export function foldEvents(events: HoloEvent[]): Folded[] {
  const folded: Folded[] = [];
  // CVE counts move for many images at once when the database is updated: one line for all
  const vulnRun = (a: HoloEvent, b: HoloEvent) => a.kind === b.kind && a.kind.startsWith("vulns_");
  const flapKey = (e: HoloEvent) => `${e.kind.replace(/_(down|up|started|ended|firing|resolved|start|end)$/, "")}|${e.host}|${e.subject}`;
  for (const e of events) {
    const last = folded[folded.length - 1];
    if (last && vulnRun(last.e, e) && last.from - e.at < 60 * 60_000) {
      last.n++;
      last.from = e.at;
      last.also.push(e.subject);
    } else if (last && flapKey(last.e) === flapKey(e) && last.from - e.at < 60 * 60_000) {
      last.n++;
      last.from = e.at;
    } else {
      folded.push({ e, n: 1, from: e.at, also: [] });
    }
  }
  return folded;
}

/** What its row goes by, in the log of the panel and in that of the console. */
export const eventKey = (e: HoloEvent) => `e:${e.at}:${e.kind}:${e.host}:${e.subject}`;

/** The pick an event is about, if it still exists. */
export function eventPick(e: HoloEvent, st: HoloState): string | null {
  if (e.kind.startsWith("session_")) {
    const s = st.sessions.find((x) => x.name === e.subject && x.host === e.host);
    return s ? `s:${s.key}` : null;
  }
  if (e.kind.startsWith("container_") || e.kind === "update_available" || e.kind.startsWith("vulns_")) {
    return st.hosts.find((h) => h.id === e.host)?.containers.some((c) => c.name === e.subject) ? `c:${e.host}/${e.subject}` : null;
  }
  if (e.kind.startsWith("route_")) {
    const r = st.routes.find((x) => x.url.replace(/^https?:\/\//, "") === e.subject);
    return r ? `r:${r.url}` : null;
  }
  if (e.kind.startsWith("host_") || e.kind.startsWith("tunnel_")) return `h:${e.subject}`;
  if (e.kind.startsWith("alert_") && (e.host || st.strayAlerts.some((a) => a.name === e.subject))) return `a:${e.host ?? ""}`;
  if (e.kind.startsWith("blockade")) return "g";
  if (e.kind === "lan_new") {
    const ip = e.detail?.split("|")[2];
    const d = st.lan.find((x) => x.ip === ip && (x.names[0] ?? x.ip) === e.subject);
    return d ? `l:${d.mac}` : null;
  }
  return null;
}
