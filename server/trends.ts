// The last 24 hours of every machine and which disk fills up first. Kept out
// of the live stream: it is heavy, slow-moving and only drawn in a few cards.

import type { HostTrend, Trends } from "../shared/types.ts";
import { FS, QUERIES, WIN_FS, query, queryRange } from "./infra.ts";
import { settings } from "./settings.ts";

const STEP_S = 900;
const POINTS = 96;
/** A forecast further away than this is noise. */
const MAX_DAYS = 180;
const GIB = 1024 ** 3;

let current: Trends = { at: 0, stepS: STEP_S, hosts: {} };
export const trends = (): Trends => current;

/** Puts a series on the fixed grid of `n` points that starts at `start`. */
export function toGrid(values: [number, string][], start: number, stepS: number, n: number): (number | null)[] {
  const out: (number | null)[] = Array(n).fill(null);
  for (const [at, v] of values) {
    const i = Math.round((at - start) / stepS);
    const x = Number(v);
    if (i >= 0 && i < n && Number.isFinite(x)) out[i] = Math.round(x * 100) / 100;
  }
  return out;
}

/** The filesystem with the fewest days left, from free bytes and their slope (bytes/s). */
export function soonestFull(list: { mount: string; free: number; slope: number }[]): HostTrend["forecast"] {
  let best: HostTrend["forecast"] = null;
  for (const { mount, free, slope } of list) {
    if (!(slope < 0) || !(free >= 0)) continue;
    const days = Math.round(free / -slope / 86400);
    if (days > MAX_DAYS || (best && best.days <= days)) continue;
    best = { mount, days, gibPerDay: Math.round(((-slope * 86400) / GIB) * 100) / 100 };
  }
  return best;
}

export async function refreshTrends(): Promise<void> {
  if (!settings().prometheusUrl) {
    current = { at: Date.now(), stepS: STEP_S, hosts: {} };
    return;
  }
  const end = Math.floor(Date.now() / 1000 / STEP_S) * STEP_S;
  const start = end - (POINTS - 1) * STEP_S;
  const range = (expr: string) => queryRange(expr, start, end, STEP_S);
  const [cpu, winCpu, mem, winMem, disk, diskByMount, winDisk, free, slope, winFree, winSlope] = await Promise.all([
    range(QUERIES.cpu),
    range(QUERIES.winCpu),
    range(QUERIES.mem),
    range(`1 - windows_memory_physical_free_bytes / (${QUERIES.winMemTotal})`),
    range(QUERIES.disk),
    range(QUERIES.diskByMount),
    range(QUERIES.winDisk),
    query(`node_filesystem_avail_bytes{${FS}}`),
    query(`deriv(node_filesystem_avail_bytes{${FS}}[14d:1h])`),
    query(`windows_logical_disk_free_bytes{${WIN_FS}}`),
    query(`deriv(windows_logical_disk_free_bytes{${WIN_FS}}[14d:1h])`),
  ]);
  const hosts: Trends["hosts"] = {};
  for (const h of settings().hosts) {
    const job = h.nodeJob ?? h.winJob;
    if (!job) continue;
    const series = (list: typeof cpu, extra: Record<string, string> = {}) => {
      const s = list.find((x) => x.metric.job === job && Object.entries(extra).every(([k, v]) => x.metric[k] === v));
      return toGrid(s?.values ?? [], start, STEP_S, POINTS);
    };
    const win = !h.nodeJob;
    const label = win ? "volume" : "mountpoint";
    const slopes = win ? winSlope : slope;
    const fs = (win ? winFree : free)
      .filter((s) => s.metric.job === job && (!h.diskMount || s.metric.mountpoint === h.diskMount))
      .map((s) => ({
        mount: s.metric[label] ?? "?",
        free: Number(s.value[1]),
        slope: Number(slopes.find((x) => x.metric.job === job && x.metric[label] === s.metric[label])?.value[1] ?? NaN),
      }));
    hosts[h.id] = {
      cpu: series(win ? winCpu : cpu),
      mem: series(win ? winMem : mem),
      disk: win ? series(winDisk) : h.diskMount ? series(diskByMount, { mountpoint: h.diskMount }) : series(disk),
      forecast: soonestFull(fs),
    };
  }
  current = { at: Date.now(), stepS: STEP_S, hosts };
}
