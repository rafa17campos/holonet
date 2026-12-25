// "Since your last visit": a stretch of the event log summed up by what it
// means, instead of line by line.

import type { AlertLevel, EventKind, HoloEvent, HostId } from "./types.ts";

export interface Outage {
  kind: "host" | "route" | "tunnel" | "container" | "blockade";
  subject: string;
  host: HostId | null;
  /** When it went down; null = before this stretch. */
  from: number | null;
  /** When it came back; null = still down. */
  to: number | null;
  times: number;
}

export interface Digest {
  from: number;
  total: number;
  /** Sessions that finished a job, latest first, once each. */
  done: { subject: string; host: HostId | null; project: string; at: number; times: number }[];
  outages: Outage[];
  alerts: { subject: string; host: HostId | null; level: AlertLevel; at: number; resolved: boolean }[];
  /** New, re-created or updated containers; detail is the image, "old → new" or the tag that was rebuilt. */
  deployed: { subject: string; host: HostId | null; detail: string; at: number }[];
  gone: { subject: string; host: HostId | null }[];
  updates: { subject: string; host: HostId | null; detail: string }[];
  /** New devices on the home network; detail is "what|brand|ip". */
  lan: { subject: string; detail: string; at: number }[];
  /** Containers whose latest CVE count change was for the better / worse. */
  vulns: { better: number; worse: { subject: string; host: HostId | null }[] };
}

export const OUTAGE: Partial<Record<EventKind, [Outage["kind"], "down" | "up"]>> = {
  host_down: ["host", "down"], host_up: ["host", "up"],
  route_down: ["route", "down"], route_up: ["route", "up"],
  tunnel_down: ["tunnel", "down"], tunnel_up: ["tunnel", "up"],
  container_down: ["container", "down"], container_up: ["container", "up"],
  blockade_start: ["blockade", "down"], blockade_end: ["blockade", "up"],
};

/** Sums up `events` (any order), all of them later than `from`. */
export function digest(events: HoloEvent[], from: number): Digest {
  const list = [...events].sort((a, b) => a.at - b.at);
  const done = new Map<string, Digest["done"][number]>();
  const outages = new Map<string, Outage>();
  const alerts = new Map<string, Digest["alerts"][number]>();
  const deployed = new Map<string, Digest["deployed"][number]>();
  const gone = new Map<string, Digest["gone"][number]>();
  const updates = new Map<string, Digest["updates"][number]>();
  const lan = new Map<string, Digest["lan"][number]>();
  /** Containers first seen in this stretch: gone again, they are not news. */
  const passing = new Set<string>();
  const known = new Set<string>();
  const vulns = new Map<string, { subject: string; host: HostId | null; last: string }>();
  for (const e of list) {
    const key = `${e.host}/${e.subject}`;
    const outage = OUTAGE[e.kind];
    if (e.kind.startsWith("container_")) {
      if (e.kind === "container_new" && !known.has(key)) passing.add(key);
      known.add(key);
    }
    if (outage) {
      const [kind, way] = outage;
      const id = kind === "blockade" ? kind : `${kind}:${key}`;
      const o = outages.get(id);
      if (way === "down") outages.set(id, { kind, subject: e.subject, host: e.host, from: e.at, to: null, times: (o?.times ?? 0) + 1 });
      else if (o) o.to = e.at;
      else outages.set(id, { kind, subject: e.subject, host: e.host, from: null, to: e.at, times: 1 });
      continue;
    }
    switch (e.kind) {
      case "session_done":
        done.set(key, { subject: e.subject, host: e.host, project: e.detail ?? "", at: e.at, times: (done.get(key)?.times ?? 0) + 1 });
        break;
      case "alert_firing":
        alerts.set(e.id ?? key, { subject: e.subject, host: e.host, level: e.level ?? "warning", at: e.at, resolved: false });
        break;
      case "alert_resolved": {
        const a = alerts.get(e.id ?? key);
        if (a) a.resolved = true;
        break;
      }
      case "container_new":
        gone.delete(key);
        updates.delete(key);
        deployed.set(key, { subject: e.subject, host: e.host, detail: e.detail ?? "", at: e.at });
        break;
      case "container_updated": {
        gone.delete(key);
        updates.delete(key);
        // several in a row: from the first version to the last
        const [from, to] = (e.detail ?? "").split(" → ");
        const before = deployed.get(key)?.detail.split(" → ");
        deployed.set(key, { subject: e.subject, host: e.host, detail: to && before?.length === 2 ? `${before[0]} → ${to}` : to ? `${from} → ${to}` : from, at: e.at });
        break;
      }
      case "container_gone":
        deployed.delete(key);
        updates.delete(key);
        // stopped and then removed: it is gone, not down
        outages.delete(`container:${key}`);
        if (passing.delete(key)) known.delete(key);
        else gone.set(key, { subject: e.subject, host: e.host });
        break;
      case "update_available":
        updates.set(key, { subject: e.subject, host: e.host, detail: e.detail ?? "" });
        break;
      case "lan_new":
        lan.set(key + (e.detail ?? ""), { subject: e.subject, detail: e.detail ?? "", at: e.at });
        break;
      case "vulns_up":
      case "vulns_down": {
        vulns.set(key, { subject: e.subject, host: e.host, last: e.kind });
        break;
      }
    }
  }
  const latest = <T extends { at: number }>(m: Map<string, T>) => [...m.values()].sort((a, b) => b.at - a.at);
  const moved = [...vulns.values()];
  return {
    from,
    total: list.length,
    done: latest(done),
    // what is still down goes first
    outages: [...outages.values()].sort((a, b) => Number(a.to !== null) - Number(b.to !== null) || (b.from ?? 0) - (a.from ?? 0)),
    alerts: latest(alerts).sort((a, b) => Number(a.resolved) - Number(b.resolved)),
    deployed: latest(deployed),
    gone: [...gone.values()],
    updates: [...updates.values()],
    lan: latest(lan),
    vulns: {
      better: moved.filter((v) => v.last === "vulns_down").length,
      worse: moved.filter((v) => v.last === "vulns_up").map(({ subject, host }) => ({ subject, host })),
    },
  };
}

/** Whether there is anything worth opening the summary for. */
export const digestWorthy = (d: Digest) =>
  d.done.length + d.outages.length + d.alerts.length + d.deployed.length + d.gone.length + d.updates.length + d.lan.length + d.vulns.worse.length > 0;
