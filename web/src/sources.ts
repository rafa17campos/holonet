// Whether what is on screen can be trusted: the sources that do not answer.

import type { HoloState, SourceKey } from "../../shared/types.ts";
import { t } from "./i18n.ts";

/** A source counts as stale after this long without a good answer. */
const STALE_AFTER: Record<SourceKey, number> = { prometheus: 90_000, grafana: 90_000, sessions: 30_000, routes: 400_000, lan: 40 * 60_000, github: 300_000, quotas: 15 * 60_000, launcher: 90_000 };

export function sourceStale(st: HoloState, k: SourceKey): boolean {
  const s = st.sources[k];
  if (s.off || unasked(st, k)) return false;
  // by the server's clock: this device's may be off
  return !s.ok || !s.at || st.generatedAt - s.at > STALE_AFTER[k];
}

/** The ones that are set up. */
export const sourcesOn = (st: HoloState) => (Object.keys(st.sources) as SourceKey[]).filter((k) => !st.sources[k].off);

/** Just started: it has not been asked yet, which is not failing. */
export const unasked = (st: HoloState, k: SourceKey) => st.sources[k].error === "not yet";

/** The ones not answering. */
export const failingSources = (st: HoloState) => sourcesOn(st).filter((k) => sourceStale(st, k));

/** Everything has been asked at least once: before that, no news is not good news. */
export const allAsked = (st: HoloState) => sourcesOn(st).every((k) => !unasked(st, k));

export const sourceName = (k: SourceKey) => ({ prometheus: "Prometheus", grafana: "Grafana", sessions: t("sessions"), routes: t("textSites"), lan: "LAN", github: "GitHub", quotas: t("srcQuotas"), launcher: t("srcLauncher") })[k];
/** For the row of little badges. */
export const sourceShort = (k: SourceKey) =>
  t(({ prometheus: "srcPrometheus", grafana: "srcGrafana", sessions: "srcSessions", routes: "srcRoutes", lan: "srcLan", github: "srcGithub", quotas: "srcQuotas", launcher: "srcLauncher" } as const)[k]);
export const sourceNote = (k: SourceKey) =>
  t(({ prometheus: "srcStalePrometheus", grafana: "srcStaleGrafana", sessions: "srcStaleSessions", routes: "srcStaleRoutes", lan: "srcStaleLan", github: "srcStaleGithub", quotas: "srcStaleQuotas", launcher: "srcStaleLauncher" } as const)[k]);
