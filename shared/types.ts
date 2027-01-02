// Shapes exchanged between the holonet server and the web client.

export type HostId = string;

/** Visual faction a container is drawn as. */
export type Faction =
  | "protocol" // user-facing apps
  | "astromech" // data and storage
  | "probe" // monitoring and observability
  | "trooper" // edge, proxies, tunnels, security
  | "hunter" // scrapers and downloaders
  | "bb8" // the Hermes agent
  | "jawa"; // anything unclassified

export interface Vulns {
  critical: number;
  high: number;
  medium: number;
  low: number;
  fixableCritical: number;
  fixableHigh: number;
  /** Of any severity, in CISA's catalogue of exploited vulnerabilities. */
  exploited?: number;
}

export interface Container {
  host: HostId;
  name: string;
  image: string;
  tag: string;
  status: string; // running, exited, restarting, ...
  faction: Faction;
  stack: string | null;
  update: { tag: string; kind: string } | null;
  vulns: Vulns | null;
  /** Its image was built on the machine: no registry has it, so no update will ever show up. */
  built?: boolean;
  /** `update` is null because somebody put it off, not because there is none. */
  updateSnoozed?: boolean;
  /** A host process checked over HTTP rather than a Docker container. */
  process?: boolean;
  busy?: boolean;
  /** Start of the image's id: tells two builds under the same tag apart. */
  imageId?: string;
}

/** How bad an alert is, from its `severity` label. */
export type AlertLevel = "critical" | "warning" | "info";

export interface Alert {
  /** All labels of the instance; stable while it fires. */
  id: string;
  name: string;
  host: HostId | null;
  severity: string;
  level: AlertLevel;
  state: string; // Alerting, Pending
  summary: string;
  since: string | null;
}

export interface HostState {
  id: HostId;
  /** null when no exporter reports on this host. */
  up: boolean | null;
  cpu: number | null; // 0..1
  mem: number | null; // 0..1
  disk: number | null; // 0..1, fullest real filesystem
  uptimeS: number | null;
  gpu: { load: number | null; tempC: number | null } | null;
  tunnelConnections: number | null;
  containers: Container[];
  /** Its WUD stopped reporting: when `containers` was last known to be true (0 = not since holonet started); null = up to date. */
  containersStale: number | null;
  /** Its cloudflared had connections and stopped reporting: when it last did; null = fine, or no tunnel. */
  tunnelStale: number | null;
  alerts: Alert[];
}

export type SessionState = "busy" | "idle" | "waiting" | "offline" | "ended";

export interface PullRequest {
  number: number;
  url: string;
  repo: string;
  /** From GitHub; absent while unknown (no token, not asked yet). */
  state?: "open" | "draft" | "merged" | "closed";
  checks?: "ok" | "fail" | "pending" | null;
}

export interface Session {
  key: string;
  host: HostId;
  source: "registry" | "hook";
  id: string;
  name: string;
  project: string;
  kind: string; // interactive, bg, ...
  entrypoint: string | null;
  /** true = reachable through Remote Control; null = unknown. */
  rc: boolean | null;
  state: SessionState;
  stateSince: number | null; // epoch ms
  startedAt: number | null;
  mission: string | null; // first prompt
  lastPrompt: string | null;
  message: string | null; // last notification (what it waits for)
  pr: PullRequest | null;
  /** This very session on claude.ai, when Remote Control is on. */
  rcUrl?: string | null;
  version: string | null;
}

export interface Route {
  url: string;
  host: HostId | "edge";
  ok: boolean | null;
  /** TLS answered by someone else (ISP blocking of Cloudflare IPs during football). */
  blocked: boolean;
  status: number | null;
  ms: number | null;
  error: string | null;
  checkedAt: number | null;
}

export type EventKind =
  | "session_started"
  | "session_ended"
  | "session_done"
  | "session_waiting"
  | "container_down"
  | "container_up"
  | "container_new"
  | "container_updated"
  | "container_gone"
  | "update_available"
  | "vulns_up"
  | "vulns_down"
  | "host_down"
  | "host_up"
  | "route_down"
  | "route_up"
  | "blockade_start"
  | "blockade_end"
  | "alert_firing"
  | "alert_resolved"
  | "tunnel_down"
  | "tunnel_up"
  | "lan_new";

export interface HoloEvent {
  at: number;
  kind: EventKind;
  host: HostId | null;
  subject: string;
  detail?: string;
  /** For alert events: how bad it is, and which one (two can share a name). */
  level?: AlertLevel;
  id?: string;
}

/** Slow-moving things that fail quietly: backups, disks, expiring keys and certificates, pending reboots. */
export type HealthKind = "backup" | "backup_check" | "offsite" | "disk" | "key" | "cert" | "reboot";

export interface HealthItem {
  id: string;
  kind: HealthKind;
  /** The machine it is about, if it is one of yours. */
  host: HostId | null;
  subject: string;
  level: "ok" | "warn" | "bad";
  /** Last success (backups), expiry (keys, certificates) or last time it was not pending (reboots), epoch ms. */
  at: number | null;
  /** When it was last in Prometheus (epoch ms), once it has been missing for a while: the rest is from then. */
  goneSince?: number;
  /** What a disk reports, as counts of bad sectors. */
  disk?: { failing: boolean; reallocated: number; pending: number; years: number | null };
  /** Who issued a web certificate and the watched sites that serve it. */
  cert?: { issuer: string | null; sites: string[] };
}

/** 24 h of a machine, one value every STEP seconds, null where there is no data. */
export interface HostTrend {
  cpu: (number | null)[];
  mem: (number | null)[];
  disk: (number | null)[];
  /** The filesystem that fills up first at the pace of the last two weeks. */
  forecast: { mount: string; days: number; gibPerDay: number } | null;
  /** When there were last numbers for it; null when there are none: then not filling up is not known either. */
  forecastAt: number | null;
}

export interface Trends {
  at: number;
  stepS: number;
  hosts: Record<HostId, HostTrend>;
}

/** What a device on the home LAN looks like it is. */
export type LanKind =
  | "router"
  | "network" // access points, switches, repeaters
  | "server"
  | "nas"
  | "vm"
  | "pc"
  | "phone"
  | "tv"
  | "speaker"
  | "printer"
  | "camera"
  | "iot"
  | "unknown";

/** What a device most likely is; the client words it. */
export type LanWhat =
  | "router"
  | "network_gear"
  | "hyperv_vm"
  | "printer"
  | "nas"
  | "home_assistant"
  | "cast_tv"
  | "airplay_tv"
  | "tv_or_phone"
  | "sonos"
  | "echo"
  | "amazon_device"
  | "spotify_speaker"
  | "iphone"
  | "alarm"
  | "camera"
  | "smart_home"
  | "windows_pc"
  | "linux"
  | "mac"
  | "android"
  | "private_mac"
  | "computer"
  | "unknown";

export interface LanPort {
  port: number;
  service: string;
  /** What a web port answered: status, page title, Server header, redirect, TLS certificate. */
  web: { status: number; title: string | null; server: string | null; redirect: string | null; cert?: string | null } | null;
  /** First line of an SSH server. */
  banner: string | null;
}

/** What Home Assistant calls a device with this MAC. */
export interface LanHa {
  name: string;
  maker: string | null;
  model: string | null;
  area: string | null;
}

/** What a device showed in earlier scans (names, mDNS services, open ports): some announce themselves only now and then. */
export interface LanPast {
  names: string[];
  services: string[];
  ports: number[];
}

/** How often it answers the scans since they are counted. */
export interface LanPresence {
  since: number;
  scans: number;
  /** 0 to 1. */
  share: number;
  /** The same by local hour of the day; null = no scan at that hour yet. */
  hours: (number | null)[];
}

export interface LanDevice {
  mac: string;
  ip: string;
  /** Maker from the MAC prefix; null for random (private) MACs. */
  maker: string | null;
  randomMac: boolean;
  /** Names it announces (mDNS, NetBIOS, UPnP), best first. */
  names: string[];
  kind: LanKind;
  what: LanWhat;
  /** Brand or detail that goes with `what` (maker without the legal suffix, Linux distro…). */
  brand: string | null;
  model: string | null;
  /** The holonet host this device is, if any. */
  host: HostId | null;
  ports: LanPort[];
  /** mDNS service types (_googlecast._tcp, …). */
  services: string[];
  firstSeen: number;
  lastSeen: number;
  /** Answered in the last scan. */
  online: boolean;
  ha?: LanHa | null;
  past?: LanPast;
  presence?: LanPresence | null;
  /** Your own words about it (from the settings). */
  note: string | null;
  /** Named or described by you: it is not news any more. */
  labelled: boolean;
}

// --- settings: everything about your network, edited from the interface --------------

/** The fixed places of the map a machine can be put in. */
export type Place = "base" | "bridge" | "computer" | "hangar" | "copilot" | "pod" | "planet1" | "planet2";
export const PLACES: Place[] = ["base", "bridge", "computer", "hangar", "copilot", "pod", "planet1", "planet2"];

export interface HostSettings {
  id: HostId;
  /** What the machine is, in each language. */
  role: { es: string; en: string };
  place: Place | null;
  /** Its address on the home LAN, to recognise it in the scan. */
  lanIp: string | null;
  /** Prometheus job of its node_exporter. */
  nodeJob: string | null;
  /** Prometheus jobs of windows_exporter and of the OpenHardwareMonitor exporter. */
  winJob: string | null;
  ohmJob: string | null;
  /** WUD watcher name, as in wud_containers{watcher=...}. */
  wudWatcher: string | null;
  /** Mountpoint for the disk gauge; null = the fullest real filesystem. */
  diskMount: string | null;
  /** RAM use (%) that is normal here (a VM host is always nearly full); null = the usual thresholds. */
  memNormal: number | null;
}

export interface RouteSettings {
  url: string;
  host: HostId | "edge";
}

/** A process outside Docker, shown as a unit on its host while its health URL answers. */
export interface ExtraUnitSettings {
  host: HostId;
  name: string;
  faction: Faction;
  label: string;
  healthUrl: string;
}

/** What you said about a device of the LAN. */
export interface LanLabel {
  name: string | null;
  what: LanWhat | null;
  host: HostId | null;
  note: string | null;
}

export interface Settings {
  /** Bumped on every save; a save must name the revision it started from. */
  rev: number;
  prometheusUrl: string;
  grafanaUrl: string;
  /** vulnwatch's API: CVE details and "not applicable" (OpenVEX) statements ("" = off). */
  vulnwatchUrl: string;
  /** Home Assistant, to name the LAN devices it knows ("" = off). */
  homeAssistantUrl: string;
  /** The machine this server runs on: its local Claude session registries belong to it. */
  localHost: HostId;
  /** Names the server answers to besides localhost and its listen address. */
  allowedHosts: string[];
  /** Home subnet to scan ("" = no scan). */
  lanCidr: string;
  hosts: HostSettings[];
  routes: RouteSettings[];
  extraUnits: ExtraUnitSettings[];
  /** Container name -> faction, before the built-in rules. */
  factions: Record<string, Faction>;
  /** MAC -> what you said about it. */
  lanLabels: Record<string, LanLabel>;
}

export type VexJustification =
  | "component_not_present"
  | "vulnerable_code_not_present"
  | "vulnerable_code_not_in_execute_path"
  | "vulnerable_code_cannot_be_controlled_by_adversary"
  | "inline_mitigations_already_exist";

export const VEX_JUSTIFICATIONS: readonly VexJustification[] = [
  "vulnerable_code_not_in_execute_path",
  "vulnerable_code_cannot_be_controlled_by_adversary",
  "inline_mitigations_already_exist",
  "vulnerable_code_not_present",
  "component_not_present",
];

/** A CRITICAL or HIGH finding in a deployed image, as vulnwatch reports it. */
export interface VulnFinding {
  id: string;
  pkg: string;
  installed: string;
  /** Version that fixes it; "" when there is none yet. */
  fixed: string;
  severity: "CRITICAL" | "HIGH" | string;
  /** In CISA's Known Exploited Vulnerabilities catalog: exploited in the wild. */
  kev?: boolean;
  /** What the flaw is, in one line and in English; missing with an older vulnwatch. */
  title?: string;
}

/** An OpenVEX statement that marks a finding not applicable. */
export interface VexStatement {
  id: string;
  status: string;
  justification: VexJustification | null;
  impactStatement: string | null;
  timestamp: string | null;
  /** "image": this image at any version; "package": that package in every image. */
  scope: "image" | "package";
  /** Who made it, e.g. "alice (holonet)". */
  author: string | null;
}

export interface VulnDetails {
  host: HostId;
  container: string;
  tag: string | null;
  scannedAt: string | null;
  findings: VulnFinding[];
  assessed: (VulnFinding & { statement: VexStatement })[];
  /** Statements can be written (vulnwatch has the VEX token configured here). */
  canMark: boolean;
}

/** owner: everything; agent: look and mark CVEs. */
export type Role = "owner" | "agent";

/** Your own account, as /api/account shows it. */
export interface Account {
  user: string;
  role: Role;
  sessions: { id: string; device: string; how: "password" | "passkey"; createdAt: number; lastSeen: number; current: boolean }[];
  /** `address` is the only name of holonet each one works at; null until known. */
  passkeys: { id: string; name: string; address: string | null; createdAt: number; lastUsed: number | null }[];
  passkeyHere: PasskeyHere;
}

/** Can the account confirm things with a passkey at the address the page is on? */
export interface PasskeyHere {
  address: string;
  /** One is for this address, or may be. */
  usable: boolean;
  /** The other addresses with one; never empty when there are passkeys but none is usable. */
  elsewhere: string[];
}

/** Something on the map to hand to Claude. */
export type JobTask = { kind: "alert"; host: string } | { kind: "container"; host: string; name: string } | { kind: "updates" };

/** A task given to Claude, and how its session is doing. */
export interface Job {
  id: number;
  at: number;
  user: string;
  kind: JobTask["kind"];
  /** "server1/webapp", "server1", or empty for all the updates. */
  subject: string;
  /** checking: the launcher did not say whether it opened, and it is being looked into; unknown: nobody could say. */
  status: "starting" | "checking" | "open" | "failed" | "unknown" | "closed" | "ended";
  state: SessionState | null;
  /** The session on claude.ai. */
  url: string | null;
  error: string | null;
}

/** An open pull request in one of your repositories. */
export interface OpenPull {
  repo: string;
  number: number;
  title: string;
  url: string;
  draft: boolean;
  author: string | null;
  /** It comes from somebody's copy of the repository: who wrote it may have no rights here. */
  fork: boolean;
  updatedAt: number;
  checks: PullRequest["checks"];
  /** It does not merge cleanly. */
  conflict: boolean;
  /** The commit it is at. */
  head: string;
  /** The branch it goes into: not always the main one. */
  base: string;
  /** GitHub deletes the branch by itself once merged: it cannot be kept. */
  autoDelete: boolean;
  /** What merging it from here does; null when it cannot be done from here. */
  merge: "merges" | "deploys" | null;
  /** It was asked to be merged from here and nobody has said how it went yet. */
  merging?: true;
}

/** A pull request as it was when somebody said yes to merging it. */
export type MergeRef = Pick<OpenPull, "repo" | "number" | "head" | "base"> & { deleteBranch: boolean };

/** What the launcher may merge: nothing without owners. */
export interface MergeRules {
  owners: string[];
  /** Repositories where a merge goes straight to production, as owner/name (into main) or owner/name#branch. */
  deploys: string[];
  /** Also the pull requests that come from a fork. */
  forks: boolean;
}

export interface Merged {
  merged: true;
  /** Why the branch is still there, if it is: asked to keep it, others build on it, it has newer commits, it is in a fork. */
  branch: "deleted" | "kept" | "stacked" | "moved" | "fork" | "failed" | "unknown";
}

/** What asking for a merge gets: done, or not known yet and to be followed by that number. */
export type MergeAnswer = Merged | { checking: number };
export interface MergeState {
  state: "checking" | "merged" | "failed" | "unknown";
  branch: Merged["branch"] | null;
  error: string | null;
}

/** A git worktree left on the machine holonet runs on. */
export interface Worktree {
  repo: string;
  path: string;
  branch: string | null;
  /** The session it was made for, by name, and its key while it is open. */
  title: string | null;
  session: string | null;
  pr: PullRequest | null;
  /** GitHub has not said whether its branch has one. */
  prUnknown?: boolean;
  /** What deleting it would free. */
  mb: number;
  usedAt: number | null;
  /** Files with changes not committed. */
  dirty: number;
  /** Commits that are nowhere else. */
  own: number;
  locked: boolean;
  /** Nothing would be lost without it. */
  spare: boolean;
}

export type QuotaTool = "claude" | "codex" | "agy";

/** One limit of a plan: how much is left of it and when it starts again. */
export interface QuotaLimit {
  /** The models it is about; null for the plan as a whole. */
  scope: string | null;
  /** Length of its window. */
  hours: number;
  /** 0 to 1; null when its window started again after it was read. */
  left: number | null;
  resetsAt: number | null;
}

export interface Quota {
  tool: QuotaTool;
  limits: QuotaLimit[];
  /** When the limits were read; null = never. */
  at: number | null;
  /** Why the last try failed: the limits, if any, are from before. */
  error: string | null;
}

/** How long something can be put off, in days. */
export const SNOOZE_DAYS = { "1d": 1, "1w": 7, "1m": 30, "3m": 90 } as const;
/** "version": until the next one (updates); "resolved": while it keeps firing (alerts). */
export type SnoozeFor = keyof typeof SNOOZE_DAYS | "version" | "resolved";

/** An alert or an update put off: it is only listed here, not in the rest of the state. */
export interface Snoozed {
  key: string;
  kind: "alert" | "update";
  host: HostId | null;
  subject: string;
  /** The alert's summary, or the version on offer. */
  detail: string;
  until: number | null;
  reason: string;
  user: string;
  at: number;
}

export interface SourceStatus {
  ok: boolean;
  error: string | null;
  at: number | null;
  /** Not configured: nothing to ask, nothing failing. */
  off?: boolean;
}

export type SourceKey = "prometheus" | "grafana" | "sessions" | "routes" | "lan" | "github" | "quotas" | "launcher";

export interface HoloState {
  generatedAt: number;
  hosts: HostState[];
  sessions: Session[];
  routes: Route[];
  events: HoloEvent[];
  /** Firing alerts whose labels name no known host. */
  strayAlerts: Alert[];
  /** Devices seen on the home LAN (the last 30 days), online first. */
  lan: LanDevice[];
  settings: Settings;
  /** Backups, disks, keys and certificates, worst first. */
  health: HealthItem[];
  snoozed: Snoozed[];
  /** Newest first; empty without a GitHub token. */
  pulls: OpenPull[];
  worktrees: Worktree[];
  /** Empty unless the launcher is told which tools to ask. */
  quotas: Quota[];
  sources: Record<SourceKey, SourceStatus>;
}

/**
 * What changed since the previous message on /api/stream. Lists of hosts are
 * the changed hosts only (merge by id); events are the new ones, newest
 * first, to put in front of the log (then trimEvents). Absent = unchanged.
 */
/** A changed host; `containers` is left out when only the gauges changed. */
export type HostPatch = Omit<HostState, "containers"> & { containers?: Container[] };

export interface HoloPatch {
  generatedAt: number;
  sources?: HoloState["sources"];
  hosts?: HostPatch[];
  /** Every machine there is, in order, when one was added, removed or moved. */
  hostIds?: HostId[];
  sessions?: Session[];
  routes?: Route[];
  strayAlerts?: Alert[];
  lan?: LanDevice[];
  settings?: Settings;
  health?: HealthItem[];
  snoozed?: Snoozed[];
  pulls?: OpenPull[];
  worktrees?: Worktree[];
  quotas?: Quota[];
  newEvents?: HoloEvent[];
  /** Sent instead of newEvents when the log cannot be patched (e.g. after a restart). */
  events?: HoloEvent[];
}

/** Sent every few seconds even when nothing changed, so the client knows the link is alive. */
export interface HoloTick {
  generatedAt: number;
  sources: HoloState["sources"];
}
