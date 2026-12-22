// The last 24 h of each machine (/api/trends): asked for every few minutes, drawn as small pixel charts.

import type { HostTrend, Trends } from "../../shared/types.ts";

let current: Trends | null = null;
const listeners = new Set<() => void>();

export const trendOf = (host: string): HostTrend | null => current?.hosts[host] ?? null;
export const onTrends = (fn: () => void) => void listeners.add(fn);

async function load(): Promise<void> {
  try {
    const res = await fetch("api/trends");
    if (!res.ok) return;
    const next = (await res.json()) as Trends;
    if (next.at === current?.at) return;
    current = next;
    for (const fn of listeners) fn();
  } catch {
    // next time
  }
}

export function startTrends(): void {
  void load();
  // the server may still be collecting its first round
  setTimeout(() => void load(), 15_000);
  setInterval(() => {
    if (document.visibilityState === "visible") void load();
  }, 5 * 60_000);
}

const H = 24;
/** A bar per value, as an SVG path 24 high. */
export const barsPath = (values: (number | null)[]): string =>
  values.map((v, i) => (v === null ? "" : `M${i} ${H}V${(H - Math.max(0.6, Math.min(1, v) * H)).toFixed(1)}h1V${H}z`)).join("");

/** A 24 h area chart of 0..1 values; gaps stay gaps. */
export function sparkline(values: (number | null)[], label: string, color = "var(--holo)"): string {
  if (!values.some((v) => v !== null)) return "";
  const known = values.filter((v): v is number => v !== null);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return `<div class="spark" role="img" aria-label="${label}: ${pct(Math.min(...known))}–${pct(Math.max(...known))}"><span>${label}</span><svg viewBox="0 0 ${values.length} ${H}" preserveAspectRatio="none" shape-rendering="crispEdges"><path d="${barsPath(values)}" fill="${color}"/></svg><em>${pct(Math.min(...known))}–${pct(Math.max(...known))}</em></div>`;
}
