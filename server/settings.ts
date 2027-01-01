// Everything about your network lives in data/settings.json, edited from the
// interface: machines and their place on the map, where their metrics come
// from, the public sites to watch, what each LAN device is. The code ships
// with none of it. Saves are validated, need the revision they started from,
// and are written atomically (the previous version is kept as .prev).

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PLACES } from "../shared/types.ts";
import type { ExtraUnitSettings, Faction, HostId, HostSettings, LanLabel, LanWhat, Place, RouteSettings, Settings } from "../shared/types.ts";
import { CONFIG } from "./config.ts";

export const FACTIONS: Faction[] = ["protocol", "astromech", "probe", "trooper", "hunter", "bb8", "jawa"];
export const LAN_WHATS: LanWhat[] = [
  "router", "network_gear", "hyperv_vm", "printer", "nas", "home_assistant", "cast_tv", "airplay_tv", "tv_or_phone", "sonos", "echo",
  "amazon_device", "spotify_speaker", "iphone", "alarm", "camera", "smart_home", "windows_pc", "linux", "mac", "android", "private_mac", "computer", "unknown",
];

export function emptySettings(): Settings {
  return { rev: 0, prometheusUrl: "", grafanaUrl: "", vulnwatchUrl: "", homeAssistantUrl: "", localHost: "", allowedHosts: [], lanCidr: "", hosts: [], routes: [], extraUnits: [], factions: {}, lanLabels: {} };
}

let current: Settings = emptySettings();
const file = () => join(CONFIG.dataDir, "settings.json");

export const settings = (): Settings => current;

export function loadSettings(): void {
  if (!existsSync(file())) {
    console.log(`no ${file()}: starting with empty settings (fill them in from the interface)`);
    current = emptySettings();
    return;
  }
  const parsed = validateSettings(JSON.parse(readFileSync(file(), "utf8")), true);
  if (typeof parsed === "string") throw new Error(`${file()}: ${parsed}`);
  if (parsed.lanCidr && !isHomeNet(parsed.lanCidr)) console.warn(`lanCidr: ${parsed.lanCidr} is not a home network and is not scanned: change it in the settings`);
  current = parsed;
}

export type SaveResult = { ok: true; settings: Settings } | { ok: false; status: 400 | 409; error: string; settings: Settings };

/** Replaces the settings if `raw.rev` is the current revision. */
export function saveSettings(raw: unknown): SaveResult {
  const parsed = validateSettings(raw);
  if (typeof parsed === "string") return { ok: false, status: 400, error: parsed, settings: current };
  if (parsed.rev !== current.rev) return { ok: false, status: 409, error: "changed meanwhile: reload and try again", settings: current };
  const next = { ...parsed, rev: current.rev + 1 };
  const tmp = `${file()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  if (existsSync(file())) renameSync(file(), `${file()}.prev`);
  renameSync(tmp, file());
  current = next;
  return { ok: true, settings: next };
}

// --- lookups ------------------------------------------------------------------------------

/** Maps a Prometheus `instance` label (with or without port) to a machine. */
export function hostFromInstance(instance: string | undefined): HostId | null {
  if (!instance) return null;
  const name = instance.split(":")[0].toLowerCase();
  return current.hosts.some((h) => h.id === name) ? name : null;
}

/**
 * Generic rules by what the software is; what you chose for a container
 * (settings.factions) goes first. The name is tried against every rule
 * before the image is (an app on an nginx image is still an app).
 */
export const FACTION_RULES: [RegExp, Faction][] = [
  [/hermes/i, "bb8"],
  [/scraper|fetcher|crawler|qbittorrent|transmission|jackett|prowlarr|sonarr|radarr|downloader|pcloud/i, "hunter"],
  [/caddy|cloudflared|crowdsec|socket-proxy|ddns|nginx|traefik|watchtower|tailscale|haproxy|wireguard/i, "trooper"],
  [/prometheus|grafana|loki|tempo|alloy|exporter|otel|vulnwatch|holonet|sbom-agent|\bwud\b|whats-up-docker|dozzle|cadvisor|uptime|blackbox/i, "probe"],
  [/postgres|redis|valkey|syncthing|machine.learning|mariadb|mysql|mongo|minio|restic|deconz|mosquitto|influx|sqlite/i, "astromech"],
  [/immich|ghostfolio|sillytavern|homeassistant|home-assistant|plex|filebrowser|jellyfin|nextcloud|paperless|vaultwarden/i, "protocol"],
];

export function factionOf(name: string, image: string): Faction {
  const chosen = current.factions[name];
  if (chosen) return chosen;
  for (const subject of [name, image]) {
    for (const [re, faction] of FACTION_RULES) if (re.test(subject)) return faction;
  }
  return "jawa";
}

// --- validation ------------------------------------------------------------------------

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const JOB_RE = /^[A-Za-z0-9_:.\-]{1,64}$/;
const MAC_RE = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const HOSTNAME_RE = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i;

class Invalid extends Error {}
const fail = (msg: string): never => {
  throw new Invalid(msg);
};

const obj = (v: unknown, where: string): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(`${where}: expected an object`);
const arr = (v: unknown, where: string, max: number): unknown[] => {
  if (!Array.isArray(v)) fail(`${where}: expected a list`);
  if ((v as unknown[]).length > max) fail(`${where}: at most ${max}`);
  return v as unknown[];
};
function str(v: unknown, where: string, max: number, re?: RegExp): string {
  if (typeof v !== "string") fail(`${where}: expected text`);
  const s = (v as string).trim();
  if (s.length > max) fail(`${where}: at most ${max} characters`);
  if (re && s && !re.test(s)) fail(`${where}: "${s}" is not valid`);
  return s;
}
/** Text or null; empty text counts as null. */
const opt = (v: unknown, where: string, max: number, re?: RegExp): string | null => (v === null || v === undefined || v === "" ? null : str(v, where, max, re) || null);
/** A whole percentage (50-99) or null. */
function percent(v: unknown, where: string): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 50 || n > 99) fail(`${where}: expected a whole number from 50 to 99`);
  return n;
}
function url(v: unknown, where: string, allowEmpty: boolean): string {
  const s = str(v ?? "", where, 300);
  if (!s && allowEmpty) return "";
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return fail(`${where}: "${s}" is not a URL`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") fail(`${where}: only http and https`);
  return s.replace(/\/+$/, "") || s;
}
const oneOf = <T extends string>(v: unknown, list: readonly T[], where: string): T => (list.includes(v as T) ? (v as T) : fail(`${where}: "${String(v)}" is not one of ${list.join(", ")}`));

/**
 * The ranges of home networks (RFC 1918), and 100.64.0.0/10 (RFC 6598), which
 * Tailscale uses. Carriers share that one among their customers, so outside a
 * tailnet it can be somebody else's: what it never is, is the open internet.
 */
const HOME_RE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
export const isHomeNet = (cidr: string): boolean => HOME_RE.test(cidr);

function cidr(v: unknown, saved: boolean): string {
  const s = str(v ?? "", "lanCidr", 18);
  if (!s) return "";
  const [ip, bits] = s.split("/");
  if (!IPV4_RE.test(ip ?? "") || !/^\d+$/.test(bits ?? "") || Number(bits) < 22 || Number(bits) > 30) fail(`lanCidr: "${s}" must be an IPv4 network from /22 to /30`);
  // One saved before this was checked must not keep holonet from starting: the scan refuses it.
  if (!saved && !isHomeNet(s)) fail(`lanCidr: "${s}" must be inside 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16 or 100.64.0.0/10`);
  return s;
}

/** The sources that get a stored token, and the files with the tokens. */
const TOKEN_FILES = {
  grafanaUrl: [CONFIG.grafanaTokenFile],
  vulnwatchUrl: [CONFIG.vulnwatchTokenFile, CONFIG.vulnwatchVexTokenFile],
  homeAssistantUrl: [CONFIG.haTokenFile],
};
export type TokenSources = Pick<Settings, keyof typeof TOKEN_FILES>;
const TOKEN_SOURCES = Object.keys(TOKEN_FILES) as (keyof TokenSources)[];

const hasToken = (path: string): boolean => {
  try {
    return path !== "" && readFileSync(path, "utf8").trim() !== "";
  } catch {
    return false;
  }
};

/** Would this save send a stored token to an address it does not go to now? */
export const movesToken = (next: Settings): boolean => TOKEN_SOURCES.some((k) => next[k] !== "" && next[k] !== current[k] && TOKEN_FILES[k].some(hasToken));

/** The addresses that get tokens, written the way they are saved; null when they are not valid. */
export function readSources(raw: unknown): TokenSources | null {
  try {
    const o = obj(raw, "sources");
    return Object.fromEntries(TOKEN_SOURCES.map((k) => [k, url(o[k], k, true)])) as unknown as TokenSources;
  } catch (err) {
    if (err instanceof Invalid) return null;
    throw err;
  }
}
export const sourcesKey = (s: TokenSources): string => JSON.stringify(TOKEN_SOURCES.map((k) => s[k]));

/** `saved`: read from disk, not sent by anybody. */
export function validateSettings(raw: unknown, saved = false): Settings | string {
  try {
    const o = obj(raw, "settings");
    const rev = o.rev === undefined ? 0 : Number(o.rev);
    if (!Number.isInteger(rev) || rev < 0) fail("rev: expected a whole number");

    const hosts: HostSettings[] = arr(o.hosts ?? [], "hosts", 40).map((h, i) => {
      const x = obj(h, `hosts[${i}]`);
      const id = str(x.id, `hosts[${i}].id`, 32, ID_RE);
      if (!id) fail(`hosts[${i}].id: required`);
      const role = obj(x.role ?? {}, `${id}.role`);
      return {
        id,
        role: { es: str(role.es ?? "", `${id}.role.es`, 120), en: str(role.en ?? "", `${id}.role.en`, 120) },
        place: x.place === null || x.place === undefined || x.place === "" ? null : oneOf(x.place, PLACES as Place[], `${id}.place`),
        lanIp: opt(x.lanIp, `${id}.lanIp`, 15, IPV4_RE),
        nodeJob: opt(x.nodeJob, `${id}.nodeJob`, 64, JOB_RE),
        winJob: opt(x.winJob, `${id}.winJob`, 64, JOB_RE),
        ohmJob: opt(x.ohmJob, `${id}.ohmJob`, 64, JOB_RE),
        wudWatcher: opt(x.wudWatcher, `${id}.wudWatcher`, 64, JOB_RE),
        diskMount: opt(x.diskMount, `${id}.diskMount`, 128, /^\/[^\s"'`\\{}]*$/),
        memNormal: percent(x.memNormal, `${id}.memNormal`),
      };
    });
    const ids = new Set<string>();
    const places = new Set<string>();
    for (const h of hosts) {
      if (ids.has(h.id)) fail(`hosts: "${h.id}" is there twice`);
      ids.add(h.id);
      if (h.place) {
        if (places.has(h.place)) fail(`hosts: two machines in the place "${h.place}"`);
        places.add(h.place);
      }
    }
    const hostRef = (v: unknown, where: string) => {
      const id = str(v, where, 32);
      if (!ids.has(id)) fail(`${where}: no machine "${id}"`);
      return id;
    };

    const routes: RouteSettings[] = arr(o.routes ?? [], "routes", 60).map((r, i) => {
      const x = obj(r, `routes[${i}]`);
      return { url: url(x.url, `routes[${i}].url`, false), host: x.host === "edge" ? "edge" : hostRef(x.host, `routes[${i}].host`) };
    });
    const extraUnits: ExtraUnitSettings[] = arr(o.extraUnits ?? [], "extraUnits", 20).map((u, i) => {
      const x = obj(u, `extraUnits[${i}]`);
      const name = str(x.name, `extraUnits[${i}].name`, 64, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
      if (!name) fail(`extraUnits[${i}].name: required`);
      return {
        host: hostRef(x.host, `extraUnits[${i}].host`),
        name,
        faction: oneOf(x.faction, FACTIONS, `extraUnits[${i}].faction`),
        label: str(x.label ?? "", `extraUnits[${i}].label`, 80),
        healthUrl: url(x.healthUrl, `extraUnits[${i}].healthUrl`, false),
      };
    });
    const factionEntries = Object.entries(obj(o.factions ?? {}, "factions"));
    if (factionEntries.length > 500) fail("factions: at most 500");
    const factions: Record<string, Faction> = {};
    for (const [name, f] of factionEntries) {
      const key = str(name, "factions", 128, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
      factions[key] = oneOf(f, FACTIONS, `factions.${key}`);
    }
    const labelEntries = Object.entries(obj(o.lanLabels ?? {}, "lanLabels"));
    if (labelEntries.length > 1000) fail("lanLabels: at most 1000");
    const lanLabels: Record<string, LanLabel> = {};
    for (const [mac, l] of labelEntries) {
      const key = mac.toLowerCase();
      if (!MAC_RE.test(key)) fail(`lanLabels: "${mac}" is not a MAC`);
      const x = obj(l, `lanLabels.${key}`);
      const label: LanLabel = {
        name: opt(x.name, `lanLabels.${key}.name`, 60),
        what: x.what === null || x.what === undefined || x.what === "" ? null : oneOf(x.what, LAN_WHATS, `lanLabels.${key}.what`),
        host: x.host === null || x.host === undefined || x.host === "" ? null : hostRef(x.host, `lanLabels.${key}.host`),
        note: opt(x.note, `lanLabels.${key}.note`, 200),
      };
      // an empty label is no label
      if (label.name || label.what || label.host || label.note) lanLabels[key] = label;
    }
    const allowedHosts = arr(o.allowedHosts ?? [], "allowedHosts", 20).map((h, i) => str(h, `allowedHosts[${i}]`, 253, HOSTNAME_RE).toLowerCase()).filter(Boolean);
    const localHost = o.localHost ? hostRef(o.localHost, "localHost") : "";
    return {
      rev,
      prometheusUrl: url(o.prometheusUrl, "prometheusUrl", true),
      grafanaUrl: url(o.grafanaUrl, "grafanaUrl", true),
      vulnwatchUrl: url(o.vulnwatchUrl ?? "", "vulnwatchUrl", true),
      homeAssistantUrl: url(o.homeAssistantUrl ?? "", "homeAssistantUrl", true),
      localHost,
      allowedHosts: [...new Set(allowedHosts)],
      lanCidr: cidr(o.lanCidr, saved),
      hosts,
      routes,
      extraUnits,
      factions,
      lanLabels,
    };
  } catch (err) {
    if (err instanceof Invalid) return err.message;
    throw err;
  }
}
