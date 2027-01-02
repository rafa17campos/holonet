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
/** Without new numbers a forecast holds for this long: it comes from the last 14 days. */
const KEEP_MS = 6 * 3600_000;

/** Where the grid of `current` starts (epoch s). */
let startedAt = 0;
let failing: string[] = [];
/** The queries that got no answer in the last round. */
export const trendsFailed = (): string[] => failing;

/** Grows with each Prometheus. */
let generation = 0;
/** Another Prometheus: nothing of the one before is kept, not even what is still being answered. */
export function forgetTrends(): void {
  generation++;
  current = { at: 0, stepS: STEP_S, hosts: {} };
  startedAt = 0;
  failing = [];
}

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

/** An older grid moved `steps` to the left: what is missing since then is empty. */
export const slide = (old: (number | null)[], steps: number): (number | null)[] => (steps > 0 ? [...old.slice(steps), ...Array<null>(Math.min(steps, old.length)).fill(null)] : old);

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
    failing = [];
    return;
  }
  const end = Math.floor(Date.now() / 1000 / STEP_S) * STEP_S;
  const start = end - (POINTS - 1) * STEP_S;
  const failed: string[] = [];
  /** null when it fails: the others go on, and what needs it keeps what it had. */
  const told = <T>(name: string, asked: Promise<T>): Promise<T | null> => asked.catch(() => (failed.push(`24 h ${name}`), null));
  const mine = generation;
  const range = (name: string, expr: string) => told(name, queryRange(expr, start, end, STEP_S));
  const [cpu, winCpu, mem, winMem, disk, diskByMount, winDisk, free, slope, winFree, winSlope] = await Promise.all([
    range("cpu", QUERIES.cpu),
    range("winCpu", QUERIES.winCpu),
    range("mem", QUERIES.mem),
    range("winMem", `1 - windows_memory_physical_free_bytes / (${QUERIES.winMemTotal})`),
    range("disk", QUERIES.disk),
    range("diskByMount", QUERIES.diskByMount),
    range("winDisk", QUERIES.winDisk),
    told("free", query(`node_filesystem_avail_bytes{${FS}}`)),
    told("slope", query(`deriv(node_filesystem_avail_bytes{${FS}}[14d:1h])`)),
    told("winFree", query(`windows_logical_disk_free_bytes{${WIN_FS}}`)),
    told("winSlope", query(`deriv(windows_logical_disk_free_bytes{${WIN_FS}}[14d:1h])`)),
  ]);
  if (mine !== generation) return;
  const now = Date.now();
  const steps = (start - startedAt) / STEP_S;
  const hosts: Trends["hosts"] = {};
  for (const h of settings().hosts) {
    const job = h.nodeJob ?? h.winJob;
    if (!job) continue;
    const old = current.hosts[h.id];
    const series = (key: "cpu" | "mem" | "disk", list: typeof cpu, extra: Record<string, string> = {}) => {
      if (!list) return old ? slide(old[key], steps) : toGrid([], start, STEP_S, POINTS);
      const s = list.find((x) => x.metric.job === job && Object.entries(extra).every(([k, v]) => x.metric[k] === v));
      return toGrid(s?.values ?? [], start, STEP_S, POINTS);
    };
    const win = !h.nodeJob;
    const label = win ? "volume" : "mountpoint";
    const slopes = win ? winSlope : slope;
    const left = win ? winFree : free;
    const fs = (left ?? [])
      .filter((s) => s.metric.job === job && (!h.diskMount || s.metric.mountpoint === h.diskMount))
      .map((s) => ({
        mount: s.metric[label] ?? "?",
        free: Number(s.value[1]),
        slope: Number(slopes?.find((x) => x.metric.job === job && x.metric[label] === s.metric[label])?.value[1] ?? NaN),
      }))
      .filter((s) => Number.isFinite(s.free) && Number.isFinite(s.slope));
    const kept = old && now - (old.forecastAt ?? 0) < KEEP_MS ? old : null;
    hosts[h.id] = {
      cpu: series("cpu", win ? winCpu : cpu),
      mem: series("mem", win ? winMem : mem),
      disk: win ? series("disk", winDisk) : h.diskMount ? series("disk", diskByMount, { mountpoint: h.diskMount }) : series("disk", disk),
      ...(fs.length ? { forecast: soonestFull(fs), forecastAt: now } : { forecast: kept?.forecast ?? null, forecastAt: kept?.forecastAt ?? null }),
    };
  }
  current = { at: now, stepS: STEP_S, hosts };
  startedAt = start;
  failing = failed;
}
