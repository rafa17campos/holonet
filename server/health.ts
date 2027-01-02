// Things that fail quietly and slowly, read from Prometheus: restic backups,
// disks (SMART), Tailscale keys, web certificates and pending reboots. Every family is optional:
// one that was never there just has no rows. One that was and is not any more, or whose
// query fails, keeps its row and says that there is no data.

import type { HealthItem, HealthKind } from "../shared/types.ts";
import { db, transaction } from "./db.ts";
import { type Sample, query } from "./infra.ts";
import { settings } from "./settings.ts";

const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** Missing for less than this (two rounds and a bit) is a scrape that did not come. */
const PATIENCE_MS = 12 * 60_000;
/** Missing for longer than this is something you do not have any more. */
export const FORGET_MS = 14 * DAY;

const QUERIES = {
  backup: "restic_backup_last_success_timestamp_seconds",
  checkOk: "restic_check_ok",
  checkAt: "restic_check_last_success_timestamp_seconds",
  offsiteOk: "restic_offsite_sync_ok",
  offsiteAt: "restic_offsite_sync_last_success_timestamp_seconds",
  smart: "smartmon_device_smart_healthy",
  smartAvailable: "smartmon_device_smart_available",
  smartAttrs: 'smartmon_attr_raw_value{name=~"reallocated_sector_ct|current_pending_sector|power_on_hours"}',
  keys: "tailscale_key_expiry_timestamp_seconds",
  certs: "probe_ssl_earliest_cert_expiry",
  certInfo: "probe_ssl_last_chain_info",
  reboot: "node_reboot_required",
  // the last time it was not pending, which dates the one that is
  rebootClear: "max_over_time(timestamp(node_reboot_required == 0)[30d:10m])",
} as const;
export type HealthSamples = Partial<Record<keyof typeof QUERIES, Sample[]>>;

/** What each kind needs; when one of them fails the old rows of that kind stay. */
const NEEDS: Record<HealthKind, (keyof typeof QUERIES)[]> = {
  backup: ["backup"],
  backup_check: ["checkOk", "checkAt"],
  offsite: ["offsiteOk", "offsiteAt"],
  disk: ["smart", "smartAvailable", "smartAttrs"],
  key: ["keys"],
  cert: ["certs", "certInfo"],
  reboot: ["reboot"], // without rebootClear it only loses its date
};

const value = (s: Sample) => Number(s.value[1]);
const RANK = { bad: 0, warn: 1, ok: 2 } as const;

/** Older than `warn` / `bad` ms: how bad it is. */
const byAge = (at: number, now: number, warn: number, bad: number): HealthItem["level"] => (now - at > bad ? "bad" : now - at > warn ? "warn" : "ok");
const byExpiry = (at: number, now: number, warn: number, bad: number): HealthItem["level"] => (at - now < bad ? "bad" : at - now < warn ? "warn" : "ok");

/** The name on a certificate that covers `host`: the host itself or the wildcard. */
function coveringName(host: string, names: string[]): string {
  const name = host.replace(/:\d+$/, "").toLowerCase();
  const wildcard = name.replace(/^[^.]+/, "*");
  return !names.includes(name) && names.includes(wildcard) ? wildcard : host;
}

/** One row per certificate, not per site: many sites can share a wildcard. */
function certItems(certs: Sample[], info: Sample[], now: number): HealthItem[] {
  const groups = new Map<string, { at: number; sites: Set<string>; info: Record<string, string> | undefined }>();
  for (const s of certs) {
    const at = value(s) * 1000;
    let site = s.metric.instance ?? "?";
    try {
      site = new URL(site).host || site;
    } catch {
      // a bare host:port target
    }
    const cert = info.find((x) => x.metric.instance === s.metric.instance && x.metric.module === s.metric.module)?.metric;
    // without its fingerprint (older blackbox exporters) a site gets its own row
    const id = `cert:${cert?.fingerprint_sha256 || s.metric.instance}`;
    const g = groups.get(id);
    if (g) {
      g.at = Math.min(g.at, at);
      g.sites.add(site);
    } else groups.set(id, { at, sites: new Set([site]), info: cert });
  }
  return [...groups].map(([id, g]) => {
    const sites = [...g.sites].sort();
    const names = (g.info?.subjectalternative ?? "").toLowerCase().split(",").filter(Boolean);
    const subject = [...new Set(sites.map((s) => coveringName(s, names)))].join(", ");
    const issuer = /(?:^|,)O=((?:\\.|[^,\\])+)/.exec(g.info?.issuer ?? "")?.[1].replace(/\\(.)/g, "$1") ?? null;
    // renewed around 30 days before: two weeks left means the renewal is failing
    return { id, kind: "cert", host: null, subject, level: byExpiry(g.at, now, 14 * DAY, 5 * DAY), at: g.at, cert: { issuer, sites } };
  });
}

/** `unwatched` gets the ids of what is there and has nothing to look after. */
export function buildHealth(r: HealthSamples, hostOf: (labels: Record<string, string>) => string | null, now = Date.now(), unwatched = new Set<string>()): HealthItem[] {
  const out: HealthItem[] = [];
  for (const s of r.backup ?? []) {
    const at = value(s) * 1000;
    const subject = s.metric.host ?? s.metric.instance ?? "?";
    // daily timers: a day and a bit is fine, two missed nights are not
    out.push({ id: `backup:${subject}`, kind: "backup", host: hostOf(s.metric), subject, level: byAge(at, now, 30 * HOUR, 54 * HOUR), at });
  }
  const find = (list: Sample[] | undefined, m: Record<string, string>, keys: string[]) => list?.find((x) => keys.every((k) => x.metric[k] === m[k]));
  for (const s of r.checkOk ?? []) {
    const last = find(r.checkAt, s.metric, ["instance", "repo", "location"]);
    const at = last ? value(last) * 1000 : null;
    const level = value(s) !== 1 ? "bad" : at !== null ? byAge(at, now, 40 * DAY, 70 * DAY) : "warn";
    const subject = `${s.metric.repo ?? "?"} · ${s.metric.location ?? "?"}`;
    out.push({ id: `check:${subject}`, kind: "backup_check", host: hostOf({ host: s.metric.repo ?? "" }), subject, level, at });
  }
  for (const s of r.offsiteOk ?? []) {
    const last = find(r.offsiteAt, s.metric, ["instance", "mode"]);
    const at = last ? value(last) * 1000 : null;
    const level = value(s) !== 1 ? "bad" : at !== null ? byAge(at, now, 9 * DAY, 20 * DAY) : "warn";
    const subject = s.metric.mode ?? "offsite";
    out.push({ id: `offsite:${s.metric.instance}:${subject}`, kind: "offsite", host: hostOf(s.metric), subject, level, at });
  }
  for (const s of r.smart ?? []) {
    // virtual disks have no SMART and always read as "not healthy"
    const available = find(r.smartAvailable, s.metric, ["instance", "disk"]);
    const disk = s.metric.disk?.replace("/dev/", "") ?? "?";
    const id = `disk:${s.metric.instance}:${disk}`;
    if (available && value(available) !== 1) {
      unwatched.add(id);
      continue;
    }
    const attr = (name: string) => {
      const a = r.smartAttrs?.find((x) => x.metric.instance === s.metric.instance && x.metric.disk === s.metric.disk && x.metric.name === name);
      return a ? value(a) : null;
    };
    const failing = value(s) !== 1;
    const reallocated = attr("reallocated_sector_ct") ?? 0;
    const pending = attr("current_pending_sector") ?? 0;
    const hours = attr("power_on_hours");
    out.push({
      id,
      kind: "disk",
      host: hostOf(s.metric),
      subject: [disk, s.metric.model ?? s.metric.product].filter(Boolean).join(" · "),
      level: failing ? "bad" : reallocated || pending ? "warn" : "ok",
      at: null,
      disk: { failing, reallocated, pending, years: hours === null ? null : Math.round((hours / 8766) * 10) / 10 },
    });
  }
  for (const s of r.keys ?? []) {
    const at = value(s) * 1000;
    const subject = s.metric.device ?? "?";
    if (at <= 0) {
      unwatched.add(`key:${subject}`); // expiry disabled
      continue;
    }
    out.push({ id: `key:${subject}`, kind: "key", host: hostOf({ host: subject.toLowerCase() }), subject, level: byExpiry(at, now, 14 * DAY, 3 * DAY), at });
  }
  for (const s of r.reboot ?? []) {
    const pending = value(s) !== 0;
    const clear = pending ? find(r.rebootClear, s.metric, ["instance", "job"]) : undefined;
    const host = hostOf(s.metric);
    const subject = host ?? s.metric.instance?.replace(/:\d+$/, "") ?? "?";
    // worth doing, never an outage: amber however long it waits
    out.push({ id: `reboot:${s.metric.instance ?? subject}`, kind: "reboot", host, subject, level: pending ? "warn" : "ok", at: clear ? value(clear) * 1000 : null });
  }
  out.push(...certItems(r.certs ?? [], r.certInfo ?? [], now));
  return out.sort((a, b) => RANK[a.level] - RANK[b.level] || a.id.localeCompare(b.id));
}

/** When each row was last in Prometheus. */
const seen = new Map<string, number>();
let failing: string[] = [];
/** The queries that got no answer in the last round. */
export const healthFailed = (): string[] => failing;

/** The rows of before a restart. */
export function loadHealth(): HealthItem[] {
  const rows = db().prepare("SELECT id, item, seen_at FROM health").all() as { id: string; item: string; seen_at: number }[];
  for (const r of rows) seen.set(r.id, r.seen_at);
  return rows.map((r) => JSON.parse(r.item) as HealthItem);
}

/** Grows with each Prometheus: what was asked to the one before is not for this one. */
let generation = 0;
/** Another Prometheus: what the one before had is not missing. */
export function forgetHealth(): void {
  generation++;
  seen.clear();
  failing = [];
  db().exec("DELETE FROM health");
}

/** A renewed certificate has another id: the old one is not missing when its sites serve others. */
const renewed = (i: HealthItem, fresh: HealthItem[]) => i.cert !== undefined && i.cert.sites.every((s) => fresh.some((f) => f.cert?.sites.includes(s)));

/** The rows that were there and are not now, from when they were. */
function missing(prev: HealthItem[], fresh: HealthItem[], unwatched: Set<string>, now: number): HealthItem[] {
  const there = new Set(fresh.map((i) => i.id));
  return prev
    .filter((i) => !there.has(i.id) && !unwatched.has(i.id) && !renewed(i, fresh) && now - (seen.get(i.id) ?? -Infinity) < FORGET_MS)
    .map((i) => {
      const at = seen.get(i.id)!;
      return now - at < PATIENCE_MS ? i : { ...i, level: i.level === "ok" ? "warn" : i.level, goneSince: at };
    });
}

function remember(fresh: HealthItem[], kept: HealthItem[], now: number): void {
  for (const i of fresh) seen.set(i.id, now);
  const all = new Set([...fresh, ...kept].map((i) => i.id));
  const gone = [...seen.keys()].filter((id) => !all.has(id));
  for (const id of gone) seen.delete(id);
  transaction((d) => {
    const put = d.prepare("INSERT INTO health (id, item, seen_at) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET item = excluded.item, seen_at = excluded.seen_at");
    for (const i of fresh) put.run(i.id, JSON.stringify(i), now);
    const drop = d.prepare("DELETE FROM health WHERE id = ?");
    for (const id of gone) drop.run(id);
  });
}

export async function collectHealth(prev: HealthItem[], now = Date.now()): Promise<HealthItem[]> {
  if (!settings().prometheusUrl) {
    failing = [];
    return [];
  }
  const names = Object.keys(QUERIES) as (keyof typeof QUERIES)[];
  const mine = generation;
  const settled = await Promise.allSettled(names.map((n) => query(QUERIES[n])));
  // Prometheus changed meanwhile: these answers are of no use, what is known of the new one is
  if (mine !== generation) return loadHealth();
  const samples: HealthSamples = {};
  const failed = new Set<string>();
  settled.forEach((res, i) => {
    if (res.status === "fulfilled") samples[names[i]] = res.value;
    else failed.add(names[i]);
  });
  const hosts = settings().hosts;
  const hostOf = (m: Record<string, string>) => {
    const name = (m.host ?? m.instance ?? "").split(":")[0].toLowerCase();
    return hosts.find((h) => h.id === name || (m.job !== undefined && (h.nodeJob === m.job || h.winJob === m.job)))?.id ?? null;
  };
  const lost = (k: HealthKind) => NEEDS[k].some((n) => failed.has(n));
  failing = [...failed];
  const unwatched = new Set<string>();
  const fresh = buildHealth(samples, hostOf, now, unwatched).filter((i) => !lost(i.kind));
  const kept = missing(prev, fresh, unwatched, now);
  remember(fresh, kept, now);
  return [...fresh, ...kept].sort((a, b) => RANK[a.level] - RANK[b.level] || a.id.localeCompare(b.id));
}
