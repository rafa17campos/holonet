// The browser's half of server/patch.ts: puts a patch on top of the state it has.

import { trimEvents } from "./events.ts";
import type { HoloPatch, HoloState } from "./types.ts";

export function applyPatch(state: HoloState, p: HoloPatch): HoloState {
  const { newEvents, events, hosts, hostIds, ...lists } = p;
  // the other lists come whole; absent = unchanged
  const next: HoloState = { ...state, ...(Object.fromEntries(Object.entries(lists).filter(([, v]) => v !== undefined)) as typeof lists) };
  if (hosts) {
    const known = new Set(state.hosts.map((h) => h.id));
    next.hosts = state.hosts.map((h) => {
      const changed = hosts.find((x) => x.id === h.id);
      return changed ? { ...h, ...changed, containers: changed.containers ?? h.containers } : h;
    });
    for (const h of hosts) if (!known.has(h.id)) next.hosts.push({ ...h, containers: h.containers ?? [] });
  }
  if (hostIds) next.hosts = hostIds.flatMap((id) => next.hosts.filter((h) => h.id === id));
  if (events) next.events = events;
  else if (newEvents) next.events = trimEvents([...newEvents, ...state.events]);
  return next;
}
