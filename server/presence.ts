// How often each LAN device answers the scans, in total and by hour of the
// day: a phone comes and goes, a tablet on the wall or a plug never leaves.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { LanPresence } from "../shared/types.ts";

export interface PresenceCount {
  /** When counting started for this device. */
  since: number;
  /** Scans since then, and those it answered, by local hour. */
  scans: number[];
  seen: number[];
}

export type PresenceBook = Record<string, PresenceCount>;

const zeros = (): number[] => new Array(24).fill(0);
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

/** Counts one scan; devices no longer known are dropped. */
export function countPresence(book: PresenceBook, known: string[], online: Set<string>, now: number): PresenceBook {
  const hour = new Date(now).getHours();
  const out: PresenceBook = {};
  for (const mac of known) {
    const old = book[mac];
    const c = old ? { since: old.since, scans: [...old.scans], seen: [...old.seen] } : { since: now, scans: zeros(), seen: zeros() };
    c.scans[hour]++;
    if (online.has(mac)) c.seen[hour]++;
    out[mac] = c;
  }
  return out;
}

/** Shares (0 to 1) for the client; null for the hours without a scan yet. */
export function presenceOf(c: PresenceCount | undefined): LanPresence | null {
  if (!c) return null;
  const scans = sum(c.scans);
  if (!scans) return null;
  return {
    since: c.since,
    scans,
    share: sum(c.seen) / scans,
    hours: c.scans.map((n, h) => (n ? Math.round((c.seen[h] / n) * 100) / 100 : null)),
  };
}

export function readPresence(path: string): PresenceBook {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as PresenceBook;
  } catch {
    return {};
  }
}

export function writePresence(path: string, book: PresenceBook): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(book), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}
