// Turns two consecutive states into the small message the browser needs.

import { sameEvent } from "../shared/events.ts";
import type { HoloPatch, HoloState, HostPatch } from "../shared/types.ts";

/** The state without what changes on every refresh (timestamps): equal keys = nothing to send. */
export function stableKey(state: HoloState): string {
  const { generatedAt, sources, ...rest } = state;
  const health = Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, [v.ok, v.error, v.off]]));
  return JSON.stringify([rest, health]);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function makePatch(prev: HoloState | null, next: HoloState): HoloPatch {
  if (!prev) return { ...next, newEvents: undefined };
  const patch: HoloPatch = { generatedAt: next.generatedAt };
  const prevSources = stableKey({ ...prev, hosts: [], sessions: [], routes: [], events: [], strayAlerts: [], lan: [], health: [], snoozed: [], pulls: [], worktrees: [], quotas: [], settings: null as never });
  const nextSources = stableKey({ ...next, hosts: [], sessions: [], routes: [], events: [], strayAlerts: [], lan: [], health: [], snoozed: [], pulls: [], worktrees: [], quotas: [], settings: null as never });
  if (prevSources !== nextSources) patch.sources = next.sources;

  // Gauges change on every refresh, containers rarely: leave the list out when it is the same.
  const hosts: HostPatch[] = [];
  for (const h of next.hosts) {
    const old = prev.hosts.find((p) => p.id === h.id);
    if (same(h, old)) continue;
    if (old && same(h.containers, old.containers)) {
      const { containers, ...rest } = h;
      hosts.push(rest);
    } else {
      hosts.push(h);
    }
  }
  if (hosts.length) patch.hosts = hosts;
  const ids = next.hosts.map((h) => h.id);
  if (!same(ids, prev.hosts.map((h) => h.id))) patch.hostIds = ids;
  if (!same(prev.sessions, next.sessions)) patch.sessions = next.sessions;
  if (!same(prev.routes, next.routes)) patch.routes = next.routes;
  if (!same(prev.strayAlerts, next.strayAlerts)) patch.strayAlerts = next.strayAlerts;
  if (!same(prev.lan, next.lan)) patch.lan = next.lan;
  if (!same(prev.settings, next.settings)) patch.settings = next.settings;
  if (!same(prev.health, next.health)) patch.health = next.health;
  if (!same(prev.snoozed, next.snoozed)) patch.snoozed = next.snoozed;
  if (!same(prev.pulls, next.pulls)) patch.pulls = next.pulls;
  if (!same(prev.worktrees, next.worktrees)) patch.worktrees = next.worktrees;
  if (!same(prev.quotas, next.quotas)) patch.quotas = next.quotas;

  if (!same(prev.events, next.events)) {
    // New events go in front; the client trims the tail the same way the server did.
    const head = prev.events[0];
    const at = head ? next.events.findIndex((e) => sameEvent(e, head)) : -1;
    if (at > 0) patch.newEvents = next.events.slice(0, at);
    else patch.events = next.events;
  }
  return patch;
}
