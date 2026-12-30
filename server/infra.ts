// Infrastructure state from Prometheus (node/windows exporters, WUD, vulnwatch)
// and firing alerts from Grafana.

import { readFileSync } from "node:fs";
import type { Alert, AlertLevel, Container, HostState, Vulns } from "../shared/types.ts";
import { CONFIG } from "./config.ts";
import { factionOf, hostFromInstance, settings } from "./settings.ts";

export interface Sample {
  metric: Record<string, string>;
  value: [number, string];
}

export async function query(expr: string): Promise<Sample[]> {
  const base = settings().prometheusUrl;
  if (!base) throw new Error("no Prometheus URL in the settings");
  const url = `${base}/api/v1/query?query=${encodeURIComponent(expr)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`prometheus ${res.status}`);
  const body = (await res.json()) as { status: string; data: { result: Sample[] } };
  if (body.status !== "success") throw new Error("prometheus query failed");
  return body.data.result;
}

/** One series per result, as [epoch seconds, value]. */
export async function queryRange(expr: string, start: number, end: number, stepS: number): Promise<{ metric: Record<string, string>; values: [number, string][] }[]> {
  const base = settings().prometheusUrl;
  if (!base) throw new Error("no Prometheus URL in the settings");
  const params = new URLSearchParams({ query: expr, start: String(start), end: String(end), step: String(stepS) });
  const res = await fetch(`${base}/api/v1/query_range?${params}`, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`prometheus ${res.status}`);
  const body = (await res.json()) as { status: string; data: { result: { metric: Record<string, string>; values: [number, string][] }[] } };
  if (body.status !== "success") throw new Error("prometheus query failed");
  return body.data.result;
}

const num = (s: Sample) => Number(s.value[1]);
const undef = (v: string | undefined) => (v === undefined || v === "undefined" || v === "" ? null : v);

/** Indexes samples by a label, keeping the max value when several share it. */
function byLabel(samples: Sample[], label: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of samples) {
    const key = s.metric[label];
    const v = num(s);
    if (key !== undefined && Number.isFinite(v)) out.set(key, Math.max(out.get(key) ?? -Infinity, v));
  }
  return out;
}

export const FS = 'fstype=~"ext4|xfs|btrfs|zfs"';

/** Drive letters only: recovery and boot partitions are always nearly full. */
export const WIN_FS = 'volume=~"[A-Z]:"';

export const QUERIES = {
  up: "up",
  cpu: '1 - avg by (job) (rate(node_cpu_seconds_total{mode="idle"}[2m]))',
  mem: "1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes",
  disk: `max by (job) (1 - node_filesystem_avail_bytes{${FS}} / node_filesystem_size_bytes{${FS}})`,
  diskByMount: `1 - node_filesystem_avail_bytes{${FS}} / node_filesystem_size_bytes{${FS}}`,
  uptime: "node_time_seconds - node_boot_time_seconds",
  winCpu: '1 - avg by (job) (rate(windows_cpu_time_total{mode="idle"}[2m]))',
  winMemFree: "windows_memory_physical_free_bytes",
  winMemTotal: "windows_cs_physical_memory_bytes or windows_memory_physical_total_bytes",
  winDisk: `max by (job) (1 - windows_logical_disk_free_bytes{${WIN_FS}} / windows_logical_disk_size_bytes{${WIN_FS}})`,
  winBoot: "windows_system_boot_time_timestamp_seconds",
  gpuLoad: 'ohm_gpunvidia_load_percent{sensor="GPU Core"}',
  gpuTemp: 'ohm_gpunvidia_celsius{sensor="GPU Core"}',
  tunnels: "cloudflared_tunnel_ha_connections",
  wud: "wud_containers",
  vulns: "vulnwatch_deployment_vulnerabilities",
  fixable: "vulnwatch_deployment_vulnerabilities_fixable",
  exploited: "vulnwatch_deployment_vulnerabilities_kev",
} as const;
type QueryName = keyof typeof QUERIES;

/**
 * Whether WUD's labels tell of an image built on the machine. Docker gives a
 * pulled image the digest its registry has for it, and a built one none... with
 * the classic store. The containerd store gives every image one, its own id:
 * there it takes a plain name, a tag that is no version (WUD says nothing of an
 * image already on its newest version) and nothing found in the registry.
 */
export function builtHere(m: Record<string, string>): boolean {
  if (m.image_digest_repo === "undefined") return true;
  return Boolean(m.image_id) && m.image_digest_repo === m.image_id
    && (m.image_name ?? "").startsWith("library/") && m.image_tag_semver === "false" && m.result_digest === "undefined";
}

/**
 * Reads every host from Prometheus. Each query stands alone: when one fails,
 * the fields it feeds keep their value from `prev` and its name is returned in
 * `failed`. Only a failed `up` query fails the whole refresh.
 */
export async function collectInfra(prev: HostState[] = []): Promise<{ hosts: HostState[]; failed: QueryName[] }> {
  if (!settings().prometheusUrl) throw new Error("no Prometheus URL in the settings");
  const names = Object.keys(QUERIES) as QueryName[];
  const settled = await Promise.allSettled(names.map((n) => query(QUERIES[n])));
  const r = {} as Record<QueryName, Sample[]>;
  const failed: QueryName[] = [];
  settled.forEach((res, i) => {
    if (res.status === "fulfilled") r[names[i]] = res.value;
    else {
      failed.push(names[i]);
      r[names[i]] = [];
    }
  });
  if (failed.includes("up")) throw (settled[names.indexOf("up")] as PromiseRejectedResult).reason;
  const lost = (...q: QueryName[]) => q.some((n) => failed.includes(n));
  const { up, cpu, mem, disk, diskByMount, uptime, winCpu, winMemFree, winMemTotal, winDisk, winBoot, gpuLoad, gpuTemp, tunnels, wud, vulns, fixable, exploited } = r;

  const upByJob = byLabel(up, "job");
  const cpuByJob = byLabel(cpu, "job");
  const memByJob = byLabel(mem, "job");
  const diskByJob = byLabel(disk, "job");
  const uptimeByJob = byLabel(uptime, "job");
  const winCpuByJob = byLabel(winCpu, "job");
  const winFree = byLabel(winMemFree, "job");
  const winTotal = byLabel(winMemTotal, "job");
  const winDiskByJob = byLabel(winDisk, "job");
  const winBootByJob = byLabel(winBoot, "job");
  const gpuLoadByJob = byLabel(gpuLoad, "job");
  const gpuTempByJob = byLabel(gpuTemp, "job");

  const tunnelByHost = new Map<string, number>();
  for (const s of tunnels) {
    const host = hostFromInstance(s.metric.instance);
    if (host) tunnelByHost.set(host, num(s));
  }

  const vulnIndex = new Map<string, Vulns>();
  const vulnKey = (s: Sample) => `${s.metric.host}/${s.metric.container}`;
  const blank = (): Vulns => ({ critical: 0, high: 0, medium: 0, low: 0, fixableCritical: 0, fixableHigh: 0 });
  for (const s of vulns) {
    const v = vulnIndex.get(vulnKey(s)) ?? blank();
    const n = num(s);
    switch (s.metric.severity) {
      case "CRITICAL": v.critical = n; break;
      case "HIGH": v.high = n; break;
      case "MEDIUM": v.medium = n; break;
      case "LOW": v.low = n; break;
    }
    vulnIndex.set(vulnKey(s), v);
  }
  for (const s of fixable) {
    const v = vulnIndex.get(vulnKey(s)) ?? blank();
    if (s.metric.severity === "CRITICAL") v.fixableCritical = num(s);
    if (s.metric.severity === "HIGH") v.fixableHigh = num(s);
    vulnIndex.set(vulnKey(s), v);
  }
  for (const s of exploited) {
    const v = vulnIndex.get(vulnKey(s));
    if (v && num(s) > 0) v.exploited = num(s);
  }

  const containersByHost = new Map<string, Container[]>();
  for (const s of wud) {
    const m = s.metric;
    const host = m.watcher;
    const name = m.name ?? m.display_name;
    if (!host || !name) continue;
    const image = m.image_name?.replace(/^library\//, "") ?? "";
    const current = m.image_tag_value ?? "";
    const candidate = undef(m.result_tag);
    const hasUpdate = m.update_available === "true";
    const c: Container = {
      host,
      name,
      image,
      tag: current,
      status: m.status ?? "unknown",
      faction: factionOf(name, image),
      stack: undef(m.stack),
      update: hasUpdate
        ? { tag: candidate && candidate !== current ? candidate : "digest", kind: undef(m.update_kind_semver_diff) ?? undef(m.update_kind_kind) ?? "unknown" }
        : null,
      vulns: vulnIndex.get(`${host}/${name}`) ?? null,
      ...(builtHere(m) ? { built: true } : {}),
      ...(undef(m.image_id) ? { imageId: m.image_id.replace(/^sha256:/, "").slice(0, 16) } : {}),
    };
    const list = containersByHost.get(host) ?? [];
    list.push(c);
    containersByHost.set(host, list);
  }

  for (const u of await collectExtraUnits(prev)) {
    const list = containersByHost.get(u.host) ?? [];
    list.push(u);
    containersByHost.set(u.host, list);
  }

  const now = Date.now() / 1000;
  // WUD runs in a container itself, so a machine with none is a WUD that does not answer
  if (!lost("wud")) for (const s of wud) if (s.metric.watcher) reportedAt.set(s.metric.watcher, Date.now());
  if (!lost("tunnels")) for (const [host, n] of tunnelByHost) if (n > 0) tunnelAt.set(host, Date.now());
  const hosts = settings().hosts.map((h): HostState => {
    const old = prev.find((x) => x.id === h.id);
    let isUp: boolean | null = null;
    let cpuV: number | null = null;
    let memV: number | null = null;
    let diskV: number | null = null;
    let uptimeV: number | null = null;
    let gpu: HostState["gpu"] = null;
    if (h.nodeJob) {
      isUp = upByJob.has(h.nodeJob) ? upByJob.get(h.nodeJob) === 1 : false;
      cpuV = cpuByJob.get(h.nodeJob) ?? null;
      memV = memByJob.get(h.nodeJob) ?? null;
      if (h.diskMount) {
        const s = diskByMount.find((x) => x.metric.job === h.nodeJob && x.metric.mountpoint === h.diskMount);
        diskV = s ? num(s) : null;
      } else {
        diskV = diskByJob.get(h.nodeJob) ?? null;
      }
      uptimeV = uptimeByJob.get(h.nodeJob) ?? null;
    }
    if (h.winJob) {
      isUp = upByJob.has(h.winJob) ? upByJob.get(h.winJob) === 1 : false;
      cpuV = winCpuByJob.get(h.winJob) ?? null;
      const free = winFree.get(h.winJob);
      const total = winTotal.get(h.winJob);
      memV = free !== undefined && total ? 1 - free / total : null;
      diskV = winDiskByJob.get(h.winJob) ?? null;
      const boot = winBootByJob.get(h.winJob);
      uptimeV = boot ? now - boot : null;
    }
    if (h.ohmJob && gpuLoadByJob.has(h.ohmJob)) {
      gpu = { load: (gpuLoadByJob.get(h.ohmJob) ?? 0) / 100, tempC: gpuTempByJob.get(h.ohmJob) ?? null };
    }
    let containers = [...(containersByHost.get(h.wudWatcher ?? "") ?? []), ...(h.wudWatcher ? [] : containersByHost.get(h.id) ?? [])]
      .sort((a, b) => a.name.localeCompare(b.name));
    const silent = Boolean(h.wudWatcher) && !lost("wud") && !containers.some((c) => !c.process);
    if (old) {
      if (lost("wud") || silent) {
        // Keep the old Docker containers, with the fresh host processes.
        const fresh = containers.filter((c) => c.process);
        containers = [...old.containers.filter((c) => !c.process), ...fresh].sort((a, b) => a.name.localeCompare(b.name));
      } else if (lost("vulns", "fixable", "exploited")) {
        // half of the numbers would tell something else: all of them as they were
        containers = containers.map((c) => {
          const was = old.containers.find((o) => o.name === c.name);
          return was ? { ...c, vulns: was.vulns } : c;
        });
      }
      if (h.nodeJob ? lost("cpu") : lost("winCpu")) cpuV = old.cpu;
      if (h.nodeJob ? lost("mem") : lost("winMemFree", "winMemTotal")) memV = old.mem;
      if (h.nodeJob ? lost("disk", "diskByMount") : lost("winDisk")) diskV = old.disk;
      if (h.nodeJob ? lost("uptime") : lost("winBoot")) uptimeV = old.uptimeS;
      if (lost("gpuLoad", "gpuTemp")) gpu = old.gpu;
    }
    if (h.wudWatcher && isUp === null) isUp = upByJob.get(`wud_${h.wudWatcher}`) === 1;
    // a laptop that is off is not an outage
    if (h.place === "pod" && isUp === false) isUp = null;
    // 1 % and 1 minute are all the map shows; finer values only make every refresh look like a change
    const pctOf = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
    return {
      id: h.id,
      up: isUp,
      cpu: pctOf(cpuV),
      mem: pctOf(memV),
      disk: pctOf(diskV),
      uptimeS: uptimeV === null ? null : Math.floor(uptimeV / 60) * 60,
      gpu: gpu ? { load: pctOf(gpu.load), tempC: gpu.tempC === null ? null : Math.round(gpu.tempC) } : null,
      tunnelConnections: lost("tunnels") ? (old?.tunnelConnections ?? null) : (tunnelByHost.get(h.id) ?? null),
      containers,
      containersStale: lost("wud") ? (old?.containersStale ?? null) : silent ? staleSince(reportedAt.get(h.wudWatcher!), Date.now()) : null,
      // off with its machine is no news; 0 connections is said by the number itself
      tunnelStale: lost("tunnels") ? (old?.tunnelStale ?? null) : tunnelByHost.has(h.id) || isUp === false ? null : tunnelSilence(tunnelAt.get(h.id), Date.now()),
      alerts: [],
    };
  });
  return { hosts, failed };
}

/** When each WUD watcher last reported its containers. */
const reportedAt = new Map<string, number>();
/** One missed scrape is not worth a word. */
const SILENT_MS = 90_000;
export const staleSince = (last: number | undefined, now: number): number | null => (last === undefined ? 0 : now - last > SILENT_MS ? last : null);

/** When each machine's tunnel last had connections. */
const tunnelAt = new Map<string, number>();
/** After a day without it, the tunnel was taken away on purpose. */
const TUNNEL_FORGET_MS = 86400_000;
export const tunnelSilence = (last: number | undefined, now: number): number | null => (last === undefined || now - last > TUNNEL_FORGET_MS || now - last <= SILENT_MS ? null : last);

const unitMisses = new Map<string, number>();

/**
 * Host processes checked over /health. A busy worker can miss one check, so a
 * unit only counts as offline after two misses in a row.
 */
async function collectExtraUnits(prev: HostState[]): Promise<Container[]> {
  return Promise.all(
    settings().extraUnits.map(async (u): Promise<Container> => {
      let status = "offline";
      let busy = false;
      try {
        const res = await fetch(u.healthUrl, { signal: AbortSignal.timeout(4000) });
        if (res.ok) {
          status = "running";
          const body = (await res.json().catch(() => ({}))) as { busy?: boolean };
          busy = Boolean(body.busy);
        }
      } catch {
        // offline
      }
      const key = `${u.host}/${u.name}`;
      const before = prev.find((h) => h.id === u.host)?.containers.find((c) => c.name === u.name);
      if (status === "running") unitMisses.delete(key);
      else {
        const misses = (unitMisses.get(key) ?? 0) + 1;
        unitMisses.set(key, misses);
        if (misses < 2 && before?.status === "running") return before;
      }
      return { host: u.host, name: u.name, image: u.label, tag: "", status, faction: u.faction, stack: null, update: null, vulns: null, process: true, busy };
    }),
  );
}

interface GrafanaAlert {
  labels: Record<string, string>;
  annotations: Record<string, string>;
  state: string;
  activeAt?: string;
}

const grafanaToken = () => (CONFIG.grafanaTokenFile ? readFileSync(CONFIG.grafanaTokenFile, "utf8").trim() : "");
/** Whether there is a token to ask with; throws when its file cannot be read. */
export const grafanaOn = () => grafanaToken() !== "";

/** The level of a `severity` label: critical, warning (also anything unknown) or info. */
export function alertLevel(severity: string | undefined): AlertLevel {
  const s = (severity ?? "").toLowerCase();
  if (/^(critical|crit|error|high|page|emergency|alert)$/.test(s)) return "critical";
  if (/^(info|informational|none|low|notice)$/.test(s)) return "info";
  return "warning";
}

/** Identity of an alert instance: all its labels, so two with the same name stay apart. */
export function alertId(labels: Record<string, string>): string {
  return Object.keys(labels)
    .sort()
    .map((k) => `${k}=${labels[k]}`)
    .join(",");
}

export async function collectAlerts(): Promise<Alert[]> {
  if (!settings().grafanaUrl) throw new Error("no Grafana URL in the settings");
  const res = await fetch(`${settings().grafanaUrl}/api/prometheus/grafana/api/v1/alerts`, {
    headers: { Authorization: `Bearer ${grafanaToken()}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`grafana ${res.status}`);
  const body = (await res.json()) as { data: { alerts: GrafanaAlert[] } };
  return body.data.alerts
    .filter((a) => a.state.startsWith("Alerting") || a.state.startsWith("Pending"))
    .map((a) => ({
      id: alertId(a.labels),
      name: a.labels.alertname ?? "alert",
      host: hostFromInstance(a.labels.host ?? a.labels.instance),
      severity: a.labels.severity ?? "warning",
      level: alertLevel(a.labels.severity),
      state: a.state.startsWith("Alerting") ? "Alerting" : "Pending",
      summary: a.annotations.summary ?? "",
      since: a.activeAt && !a.activeAt.startsWith("0001") ? a.activeAt : null,
    }));
}
