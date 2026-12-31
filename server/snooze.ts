// "Not now" for an alert or an update: it leaves the map, the counts and the
// lists until a date, until the next version or until the alert resolves, and
// waits in a list of its own. Only what holonet shows changes: Grafana and WUD
// go on as they were.

import type { Alert, HostState, Snoozed, SnoozeFor } from "../shared/types.ts";
import { SNOOZE_DAYS } from "../shared/types.ts";
import { db } from "./db.ts";

const DAY = 86400_000;

export interface Snooze {
  key: string;
  /** null = until the next version (updates) or until it resolves (alerts). */
  until: number | null;
  /** Updates: the version on offer when it was put off. */
  version: string | null;
  reason: string;
  user: string;
  at: number;
}

export const alertKey = (a: Alert) => `alert:${a.id}`;
export const updateKey = (c: { host: string; name: string }) => `update:${c.host}/${c.name}`;

const list = () => db().prepare("SELECT key, until, version, reason, user, at FROM snoozes").all() as unknown as Snooze[];
export const snoozes = (): Map<string, Snooze> => new Map(list().map((s) => [s.key, s]));

const updateHeld = (s: Snooze | undefined, version: string, now: number): s is Snooze => Boolean(s && (s.until === null ? s.version === version : s.until > now));
const alertHeld = (s: Snooze | undefined, now: number): s is Snooze => Boolean(s && (s.until === null || s.until > now));

/** Takes what is snoozed out of the state and lists it apart. */
export function withSnoozes(hosts: HostState[], strayAlerts: Alert[], held: Map<string, Snooze>, now = Date.now()): { hosts: HostState[]; strayAlerts: Alert[]; snoozed: Snoozed[] } {
  if (!held.size) return { hosts, strayAlerts, snoozed: [] };
  const snoozed: Snoozed[] = [];
  const add = (s: Snooze, about: Pick<Snoozed, "kind" | "host" | "subject" | "detail">) => snoozed.push({ key: s.key, until: s.until, reason: s.reason, user: s.user, at: s.at, ...about });
  const awake = (a: Alert) => {
    const s = held.get(alertKey(a));
    if (!alertHeld(s, now)) return true;
    add(s, { kind: "alert", host: a.host, subject: a.name, detail: a.summary });
    return false;
  };
  const out = hosts.map((h) => ({
    ...h,
    alerts: h.alerts.filter(awake),
    containers: h.containers.map((c) => {
      const s = c.update ? held.get(updateKey(c)) : undefined;
      if (!c.update || !updateHeld(s, c.update.tag, now)) return c;
      add(s, { kind: "update", host: c.host, subject: c.name, detail: c.update.tag });
      return { ...c, update: null, updateSnoozed: true };
    }),
  }));
  return { hosts: out, strayAlerts: strayAlerts.filter(awake), snoozed };
}

/** The ones that have served their purpose: their date passed, the alert resolved, the container moved on. */
export function spent(held: Iterable<Snooze>, hosts: HostState[], alerts: Alert[] | null, now: number): string[] {
  const firing = alerts && new Set(alerts.map(alertKey));
  const updates = new Map(hosts.flatMap((h) => h.containers.map((c) => [updateKey(c), c.update?.tag ?? null] as const)));
  return [...held]
    .filter((s) => {
      if (s.until !== null) return s.until <= now;
      if (s.key.startsWith("alert:")) return firing !== null && !firing.has(s.key);
      // a container that is not there may just be restarting
      return updates.has(s.key) && updates.get(s.key) !== s.version;
    })
    .map((s) => s.key);
}

/** `alerts` is null when Grafana did not answer: nothing is known to have resolved. */
export function dropSpent(hosts: HostState[], alerts: Alert[] | null, now = Date.now()): void {
  const gone = spent(list(), hosts, alerts, now);
  for (const key of gone) wake(key);
}

/** Puts off something that is there right now; an error string when it cannot be. */
export function snooze(body: Record<string, unknown>, hosts: HostState[], alerts: Alert[], user: string, now = Date.now()): Snooze | string {
  const key = typeof body.key === "string" ? body.key : "";
  const length = body.for as SnoozeFor;
  const reason = typeof body.reason === "string" ? body.reason.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  const update = hosts.flatMap((h) => h.containers).find((c) => c.update && updateKey(c) === key)?.update;
  const alert = alerts.find((a) => alertKey(a) === key);
  if (!update && !alert) return "that is not there any more";
  const days = Object.hasOwn(SNOOZE_DAYS, String(length)) ? SNOOZE_DAYS[length as keyof typeof SNOOZE_DAYS] : null;
  // a new image under the same tag has no version to wait for
  const open = (length === "version" && update && update.tag !== "digest") || (length === "resolved" && alert);
  if (days === null && !open) return "for: 1d, 1w, 1m, 3m, version (updates) or resolved (alerts)";
  const s: Snooze = { key, until: days === null ? null : now + days * DAY, version: update?.tag ?? null, reason, user, at: now };
  db().prepare("INSERT OR REPLACE INTO snoozes (key, until, version, reason, user, at) VALUES (?, ?, ?, ?, ?, ?)").run(s.key, s.until, s.version, s.reason, s.user, s.at);
  return s;
}

export const wake = (key: string): boolean => db().prepare("DELETE FROM snoozes WHERE key = ?").run(key).changes > 0;
