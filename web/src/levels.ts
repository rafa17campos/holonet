// When a gauge is worth a colour, shared by the map, the panel and text mode.

import type { HoloState } from "../../shared/types.ts";

export type Level = "" | "warn" | "crit";

/** Orange above 75 %, red above 90 %; `normal` (%) moves both up where a high value is business as usual. */
export function gaugeLevel(v: number | null, normal: number | null = null): Level {
  if (v === null) return "";
  const warn = normal === null ? 0.75 : normal / 100;
  const crit = normal === null ? 0.9 : Math.max(0.9, (normal + (100 - normal) * 0.6) / 100);
  return v > crit ? "crit" : v > warn ? "warn" : "";
}

export const memNormal = (st: HoloState | null, host: string) => st?.settings.hosts.find((h) => h.id === host)?.memNormal ?? null;
