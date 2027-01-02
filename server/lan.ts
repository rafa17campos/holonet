// Home LAN discovery: who is on the network and what each thing is.
//
// Runs from the server's own network namespace (the container uses network_mode host),
// as an unprivileged user and with no extra tools:
//   1. a TCP connect to every address of the subnet, which makes the kernel
//      resolve its MAC, then /proc/net/arp says who answered;
//   2. mDNS (service types, instance names, models), SSDP/UPnP (friendly
//      name, maker, model) and NetBIOS (Windows/NAS names);
//   3. a short list of TCP ports, with the web page title, the TLS
//      certificate and the SSH banner where there is one;
//   4. the maker from the MAC prefix (Wireshark's manuf list, cached).
// Then a few rules turn that into a kind (router, NAS, phone, TV…) and a label.

import { createSocket } from "node:dgram";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { gunzipSync } from "node:zlib";
import type { LanDevice, LanHa, LanKind, LanPast, LanPort, LanWhat, Settings } from "../shared/types.ts";
import { CONFIG } from "./config.ts";
import { isHomeNet } from "./settings.ts";

// --- ports ---------------------------------------------------------------------

export const PORTS: Record<number, string> = {
  21: "ftp", 22: "ssh", 23: "telnet", 53: "dns", 80: "http", 139: "netbios", 443: "https", 445: "smb",
  548: "afp", 554: "rtsp", 631: "ipp", 1400: "sonos", 1883: "mqtt", 3000: "http", 3389: "rdp",
  5000: "http", 5001: "https", 5900: "vnc", 6668: "tuya", 7000: "airplay", 8000: "http", 8008: "cast-http",
  8009: "googlecast", 8080: "http", 8123: "home-assistant", 8443: "https", 8888: "http", 9000: "http",
  9100: "jetdirect/node-exporter", 9182: "windows-exporter", 32400: "plex", 49152: "upnp", 62078: "apple-sync",
};
const WEB_PORTS = new Set([80, 443, 3000, 5000, 5001, 8000, 8080, 8123, 8443, 8888, 9000, 32400]);
const TLS_PORTS = new Set([443, 5001, 8443]);

type PortState = "open" | "closed" | "timeout";

function tcp(ip: string, port: number, timeoutMs: number): Promise<PortState> {
  return new Promise((resolve) => {
    const s = connect({ host: ip, port });
    const done = (r: PortState) => {
      s.destroy();
      resolve(r);
    };
    s.setTimeout(timeoutMs, () => done("timeout"));
    s.once("connect", () => done("open"));
    s.once("error", (e: NodeJS.ErrnoException) => done(e.code === "ECONNREFUSED" ? "closed" : "timeout"));
  });
}

/** Runs `fn` over `items` with at most `n` at a time. */
async function pool<T, R>(items: T[], n: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

// --- subnet and ARP ------------------------------------------------------------------

function ipToInt(ip: string): number {
  return ip.split(".").reduce((n, o) => (n << 8) + Number(o), 0) >>> 0;
}
const intToIp = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");

/** Every host address of an IPv4 CIDR (up to a /22). */
export function hostsOf(cidr: string): string[] {
  const [base, bitsText] = cidr.split("/");
  const bits = Number(bitsText);
  if (!(bits >= 22 && bits <= 30)) throw new Error(`refusing to scan ${cidr}: use a /22 to /30`);
  if (!isHomeNet(cidr)) throw new Error(`refusing to scan ${cidr}: it is not a home network`);
  const size = 2 ** (32 - bits);
  const start = (ipToInt(base) & ~(size - 1)) >>> 0;
  return Array.from({ length: size - 2 }, (_, i) => intToIp(start + 1 + i));
}

function inCidr(ip: string, cidr: string): boolean {
  const [base, bits] = cidr.split("/");
  const mask = bits === "0" ? 0 : (~0 << (32 - Number(bits))) >>> 0;
  return ((ipToInt(ip) & mask) >>> 0) === ((ipToInt(base) & mask) >>> 0);
}

/** Complete entries of the kernel ARP table inside the subnet: ip -> mac. */
export function readArp(cidr: string, text = readFileSync("/proc/net/arp", "utf8")): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split("\n").slice(1)) {
    const [ip, , flags, mac] = line.trim().split(/\s+/);
    if (!ip || flags !== "0x2" || !mac || mac === "00:00:00:00:00:00") continue;
    if (inCidr(ip, cidr)) out.set(ip, mac.toLowerCase());
  }
  return out;
}

/** This machine's own address and MAC in the subnet (it is never in its own ARP table). */
function selfIn(cidr: string): [string, string] | null {
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal && inCidr(a.address, cidr)) return [a.address, a.mac.toLowerCase()];
  }
  return null;
}

function defaultGateway(): string | null {
  try {
    for (const line of readFileSync("/proc/net/route", "utf8").split("\n").slice(1)) {
      const f = line.trim().split(/\s+/);
      if (f[1] === "00000000" && f[2]) {
        const hex = f[2];
        return [6, 4, 2, 0].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(".");
      }
    }
  } catch {
    // not Linux
  }
  return null;
}

// --- makers (MAC prefixes) -----------------------------------------------------------

interface Ouis {
  exact: Map<string, string>;
  ranges: { prefix: string; bits: number; name: string }[];
}
let ouis: Ouis | null = null;
const MANUF_URL = "https://www.wireshark.org/download/automated/data/manuf.gz";

/** Loads the maker list, downloading it when missing or older than 30 days. */
async function loadOuis(): Promise<Ouis> {
  const file = join(CONFIG.dataDir, "manuf.txt");
  const old = !existsSync(file) || Date.now() - statSync(file).mtimeMs > 30 * 86400_000;
  if (old) {
    try {
      const res = await fetch(MANUF_URL, { signal: AbortSignal.timeout(20_000) });
      if (res.ok) {
        writeFileSync(file, gunzipSync(Buffer.from(await res.arrayBuffer())));
        ouis = null;
      }
    } catch {
      // keep the old copy, if any
    }
  }
  if (ouis) return ouis;
  const parsed: Ouis = { exact: new Map(), ranges: [] };
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!line || line.startsWith("#")) continue;
      const [prefix, short, long] = line.split("\t").map((s) => s?.trim());
      if (!prefix || !short) continue;
      const name = long || short;
      const [hex, bits] = prefix.split("/");
      if (!bits) parsed.exact.set(hex.toLowerCase(), name);
      else parsed.ranges.push({ prefix: hex.toLowerCase().replace(/:/g, ""), bits: Number(bits), name });
    }
  }
  ouis = parsed;
  return parsed;
}

/** A MAC with the "locally administered" bit: phones and laptops hiding their real address. */
export const isRandomMac = (mac: string) => (parseInt(mac.slice(0, 2), 16) & 2) === 2;

function makerOf(mac: string, list: Ouis): string | null {
  const flat = mac.replace(/:/g, "");
  for (const r of list.ranges) {
    const nibbles = r.bits / 4;
    if (flat.slice(0, nibbles) === r.prefix.slice(0, nibbles)) return r.name;
  }
  return list.exact.get(mac.slice(0, 8)) ?? null;
}

// --- mDNS ---------------------------------------------------------------------------

interface MdnsInfo {
  names: Set<string>; // hostnames (.local)
  instances: Set<string>; // friendly instance names
  services: Set<string>; // _googlecast._tcp, …
  txt: Map<string, string>; // model hints (md, model, fn, ty, …)
}

function encodeName(name: string): Buffer {
  const parts = name.split(".").filter(Boolean).map((l) => Buffer.concat([Buffer.from([Buffer.byteLength(l)]), Buffer.from(l)]));
  return Buffer.concat([...parts, Buffer.from([0])]);
}

/** A query for PTR records of every name, asking for unicast answers (QU). */
function mdnsQuery(names: string[]): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(names.length, 4);
  const qs = names.map((n) => {
    const tail = Buffer.alloc(4);
    tail.writeUInt16BE(12, 0); // PTR
    tail.writeUInt16BE(0x8001, 2); // QU + IN
    return Buffer.concat([encodeName(n), tail]);
  });
  return Buffer.concat([header, ...qs]);
}

function readName(buf: Buffer, offset: number): [string, number] {
  const labels: string[] = [];
  let pos = offset;
  let end = -1;
  for (let jumps = 0; jumps < 20; jumps++) {
    const len = buf[pos];
    if (len === undefined) break;
    if (len === 0) {
      pos++;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (end < 0) end = pos + 2;
      pos = ((len & 0x3f) << 8) | buf[pos + 1];
      continue;
    }
    labels.push(buf.toString("utf8", pos + 1, pos + 1 + len));
    pos += 1 + len;
  }
  return [labels.join("."), end >= 0 ? end : pos];
}

interface Rr {
  name: string;
  type: number;
  data: string | string[] | { port: number; target: string };
}

/** Parses the answer, authority and additional records of a DNS message. */
export function parseDns(buf: Buffer): Rr[] {
  const out: Rr[] = [];
  if (buf.length < 12) return out;
  const qd = buf.readUInt16BE(4);
  const total = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  let pos = 12;
  for (let i = 0; i < qd; i++) pos = readName(buf, pos)[1] + 4;
  for (let i = 0; i < total && pos < buf.length; i++) {
    const [name, after] = readName(buf, pos);
    const type = buf.readUInt16BE(after);
    const len = buf.readUInt16BE(after + 8);
    const start = after + 10;
    let data: Rr["data"] = "";
    if (type === 12) data = readName(buf, start)[0];
    else if (type === 33) data = { port: buf.readUInt16BE(start + 4), target: readName(buf, start + 6)[0] };
    else if (type === 1 && len === 4) data = [...buf.subarray(start, start + 4)].join(".");
    else if (type === 16) {
      const parts: string[] = [];
      for (let p = start; p < start + len; ) {
        const l = buf[p];
        parts.push(buf.toString("utf8", p + 1, p + 1 + l));
        p += 1 + l;
      }
      data = parts;
    }
    out.push({ name, type, data });
    pos = start + len;
  }
  return out;
}

const TXT_KEYS = new Set(["md", "model", "fn", "ty", "usb_mfg", "usb_mdl", "am", "manufacturer", "name", "vendor"]);

async function mdnsBrowse(waitMs: number): Promise<Map<string, MdnsInfo>> {
  const byIp = new Map<string, MdnsInfo>();
  const info = (ip: string) => {
    let i = byIp.get(ip);
    if (!i) {
      i = { names: new Set(), instances: new Set(), services: new Set(), txt: new Map() };
      byIp.set(ip, i);
    }
    return i;
  };
  const types = new Set<string>();
  const sock = createSocket({ type: "udp4", reuseAddr: true });
  sock.on("error", () => undefined);
  sock.on("message", (msg, rinfo) => {
    let records: Rr[];
    try {
      records = parseDns(msg);
    } catch {
      return;
    }
    const i = info(rinfo.address);
    for (const r of records) {
      if (r.type === 12 && r.name === "_services._dns-sd._udp.local" && typeof r.data === "string") types.add(r.data);
      else if (r.type === 12 && typeof r.data === "string") {
        i.services.add(r.name.replace(/\.local$/, ""));
        i.instances.add(r.data.replace(`.${r.name}`, "").replace(/\\(\d{3})/g, (_m, d) => String.fromCharCode(Number(d))));
      } else if (r.type === 33 && typeof r.data === "object" && !Array.isArray(r.data)) i.names.add(r.data.target.replace(/\.local$/, ""));
      else if (r.type === 1) i.names.add(r.name.replace(/\.local$/, ""));
      else if (r.type === 16 && Array.isArray(r.data)) {
        if (r.name.includes("_services")) continue;
        for (const kv of r.data) {
          const eq = kv.indexOf("=");
          const k = kv.slice(0, eq).toLowerCase();
          if (eq > 0 && TXT_KEYS.has(k) && kv.slice(eq + 1)) i.txt.set(k, kv.slice(eq + 1));
        }
      }
    }
  });
  await new Promise<void>((resolve) => sock.bind(0, () => resolve()));
  const send = (names: string[]) => {
    // a few names per packet keeps each one small
    for (let k = 0; k < names.length; k += 8) sock.send(mdnsQuery(names.slice(k, k + 8)), 5353, "224.0.0.251");
  };
  send(["_services._dns-sd._udp.local"]);
  await new Promise((r) => setTimeout(r, waitMs / 2));
  send([...types, "_device-info._tcp.local"]);
  await new Promise((r) => setTimeout(r, waitMs / 2));
  sock.close();
  return byIp;
}

// --- SSDP / UPnP ----------------------------------------------------------------------

interface UpnpInfo {
  server: string | null;
  friendlyName: string | null;
  manufacturer: string | null;
  model: string | null;
}

async function ssdpSearch(waitMs: number): Promise<Map<string, UpnpInfo>> {
  const locations = new Map<string, { location: string | null; server: string | null }>();
  const sock = createSocket({ type: "udp4", reuseAddr: true });
  sock.on("error", () => undefined);
  sock.on("message", (msg, rinfo) => {
    const text = msg.toString("utf8");
    const header = (h: string) => text.match(new RegExp(`^${h}:\\s*(.+)$`, "im"))?.[1]?.trim() ?? null;
    if (!locations.has(rinfo.address)) locations.set(rinfo.address, { location: header("location"), server: header("server") });
  });
  await new Promise<void>((resolve) => sock.bind(0, () => resolve()));
  const search = Buffer.from('M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ssdp:all\r\n\r\n');
  sock.send(search, 1900, "239.255.255.250");
  await new Promise((r) => setTimeout(r, waitMs));
  sock.close();
  const out = new Map<string, UpnpInfo>();
  await pool([...locations], 8, async ([ip, { location, server }]) => {
    const u: UpnpInfo = { server, friendlyName: null, manufacturer: null, model: null };
    if (location?.startsWith("http") && URL.parse(location)?.hostname === ip) {
      try {
        const xml = (await httpGet(location, 2500)).body;
        const tag = (t: string) => xml.match(new RegExp(`<${t}>([^<]{1,120})</${t}>`, "i"))?.[1]?.trim() ?? null;
        u.friendlyName = tag("friendlyName");
        u.manufacturer = tag("manufacturer");
        u.model = [tag("modelName"), tag("modelNumber")].filter(Boolean).join(" ") || null;
      } catch {
        // no description
      }
    }
    out.set(ip, u);
  });
  return out;
}

// --- NetBIOS ----------------------------------------------------------------------------

/** NetBIOS node status: the machine name Windows and NAS boxes announce. */
async function netbiosNames(ips: string[], waitMs: number): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const sock = createSocket("udp4");
  sock.on("error", () => undefined);
  sock.on("message", (msg, rinfo) => {
    try {
      // header, then the questions (usually none in an answer), then one RR: name, type, class, ttl, length
      let pos = 12;
      for (let q = msg.readUInt16BE(4); q > 0; q--) pos = readName(msg, pos)[1] + 4;
      pos = readName(msg, pos)[1] + 10;
      const count = msg[pos];
      for (let i = 0; i < count; i++) {
        const at = pos + 1 + i * 18;
        const name = msg.toString("latin1", at, at + 15).trim();
        const suffix = msg[at + 15];
        const group = (msg.readUInt16BE(at + 16) & 0x8000) !== 0;
        if (suffix === 0 && !group && name) {
          out.set(rinfo.address, name);
          break;
        }
      }
    } catch {
      // malformed
    }
  });
  await new Promise<void>((resolve) => sock.bind(0, () => resolve()));
  // "*" in NetBIOS first-level encoding, type NBSTAT
  const name = Buffer.concat([Buffer.from([32]), Buffer.from("CK" + "AA".repeat(15)), Buffer.from([0])]);
  const packet = Buffer.concat([Buffer.from([0x13, 0x37, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0]), name, Buffer.from([0, 0x21, 0, 1])]);
  for (const ip of ips) sock.send(packet, 137, ip);
  await new Promise((r) => setTimeout(r, waitMs));
  sock.close();
  return out;
}

// --- web and SSH fingerprints -------------------------------------------------------------

// Any device can answer anything here, or never finish: every probe has a size
// limit and a deadline for the whole of it, not only for the silences.

export function httpGet(url: string, timeoutMs: number): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string; cert: string | null }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(
      u,
      { method: "GET", timeout: timeoutMs, rejectUnauthorized: false, headers: { "User-Agent": "holonet-lan/1", Accept: "text/html,*/*" } },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const sock = res.socket as Socket & { getPeerCertificate?: () => { subject?: { CN?: string; O?: string } } };
        const peer = sock.getPeerCertificate?.();
        const cert = peer?.subject ? [peer.subject.CN, peer.subject.O].filter(Boolean).join(" · ") || null : null;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size <= 65536) chunks.push(c);
          else res.destroy();
        });
        const finish = () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8"), cert });
        res.on("end", finish);
        res.on("close", finish);
      },
    );
    const deadline = setTimeout(() => req.destroy(new Error("timeout")), timeoutMs * 2);
    req.on("close", () => clearTimeout(deadline));
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

export const clean = (s: string | null | undefined, n = 80) => {
  const t = (s ?? "").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, n) : null;
};

/** Stops at the next "<", so that a page full of unfinished titles takes no longer than any other. */
export const titleOf = (html: string) => clean(html.match(/<title[^<>]*>([^<]*)<\/title>/i)?.[1]?.replace(/&amp;/g, "&"));

async function webInfo(ip: string, port: number): Promise<LanPort["web"]> {
  const scheme = TLS_PORTS.has(port) ? "https" : "http";
  try {
    const r = await httpGet(`${scheme}://${ip}:${port}/`, 2500);
    const title = titleOf(r.body);
    const server = clean(String(r.headers.server ?? "")) ;
    const location = clean(String(r.headers.location ?? ""), 120);
    return { status: r.status, title, server, redirect: location, cert: r.cert };
  } catch {
    return null;
  }
}

/** RFC 4253: 255 characters at most, maybe after a few lines of something else. */
const BANNER_MAX = 1024;

export function sshBanner(ip: string, port = 22, timeoutMs = 2000): Promise<string | null> {
  return new Promise((resolve) => {
    const s = connect({ host: ip, port });
    let data = "";
    const deadline = setTimeout(() => done(null), timeoutMs);
    const done = (v: string | null) => {
      clearTimeout(deadline);
      s.destroy();
      resolve(v);
    };
    s.on("data", (c) => {
      data += c.toString("latin1", 0, BANNER_MAX);
      if (data.includes("\n")) done(clean(data.split("\n")[0], 80));
      else if (data.length >= BANNER_MAX) done(null);
    });
    s.on("error", () => done(null));
    s.on("close", () => done(null));
  });
}

/** The certificate of a TLS port that is not a web server (or did not answer HTTP). */
export function tlsCert(ip: string, port: number, timeoutMs = 2000): Promise<string | null> {
  return new Promise((resolve) => {
    const done = (v: string | null) => {
      clearTimeout(deadline);
      s.destroy();
      resolve(v);
    };
    const s = tlsConnect({ host: ip, port, rejectUnauthorized: false }, () => {
      const c = s.getPeerCertificate();
      done(c?.subject ? [c.subject.CN, c.subject.O].filter(Boolean).join(" · ") || null : null);
    });
    const deadline = setTimeout(() => done(null), timeoutMs);
    s.on("error", () => done(null));
    s.on("close", () => done(null));
  });
}

// --- classification --------------------------------------------------------------------------

interface Evidence {
  ip: string;
  mac: string;
  maker: string | null;
  gateway: boolean;
  ports: number[];
  mdns: MdnsInfo | undefined;
  upnp: UpnpInfo | undefined;
  netbios: string | undefined;
  web: LanPort[];
  ssh: string | null;
}

const has = (set: Iterable<string> | undefined, re: RegExp) => [...(set ?? [])].some((s) => re.test(s));

/** Google Play services: Nearby Presence and Quick Share. */
const ANDROID = /_nearbypresence|_FC9F5ED42C8A/i;

/** Turns what the scan saw into a kind and what it most likely is (a code the client translates). First rule that matches wins. */
export function classify(e: Evidence): { kind: LanKind; what: LanWhat; brand: string | null } {
  const maker = e.maker ?? "";
  const brand = maker ? short(maker) : null;
  const svc = e.mdns?.services;
  const title = e.web.map((w) => w.web?.title ?? "").join(" ");
  const p = (n: number) => e.ports.includes(n);
  const is = (kind: LanKind, what: LanWhat, b: string | null = brand) => ({ kind, what, brand: b });

  if (e.gateway) return is("router", "router");
  if (/^Microsoft/.test(maker) && e.mac.startsWith("00:15:5d")) return is("vm", "hyperv_vm", null);
  // before AirPlay and NetBIOS: a Mac can answer to both
  if (/^(iMac|Mac(Book|mini|Pro)?)[A-Za-z]*\d+,\d+$/.test(e.mdns?.txt.get("model") ?? "")) return is("pc", "mac", "Apple");
  if (has(svc, /_ipp|_printer|_pdl-datastream|_uscan|_scanner/) || p(631) || (p(9100) && /HP|Canon|Epson|Brother|Xerox|Lexmark/i.test(maker)))
    return is("printer", "printer");
  if (/QNAP|Synology|Western Digital|Buffalo|Asustor|TerraMaster/i.test(maker) || /QTS|QNAP|Synology|DiskStation/i.test(title)) return is("nas", "nas");
  if (p(8123) || /Home Assistant/i.test(title)) return is("server", "home_assistant", null);
  if (has(svc, /_googlecast/) || p(8009)) return is("tv", "cast_tv");
  if (has(svc, /_airplay|_display/) && !has(svc, /_companion-link/)) return is("tv", "airplay_tv");
  if (has(svc, /_sonos/) || p(1400)) return is("speaker", "sonos", "Sonos");
  if (/Amazon Technologies/i.test(maker)) return is("speaker", has(svc, /_matter|_spotify/) ? "echo" : "amazon_device", "Amazon");
  if (has(svc, /_spotify-connect/) && !e.ports.some((x) => [22, 445, 3389].includes(x))) return is("speaker", "spotify_speaker");
  if (p(62078) || has(svc, /_apple-mobdev2|_companion-link/)) return is("phone", "iphone", "Apple");
  if (/Crow Electronic/i.test(maker)) return is("iot", "alarm", "Crow");
  if (p(554) || has(svc, /_rtsp|_onvif/) || /Hikvision|Dahua|Reolink|Axis|Amcrest|Imou|Ezviz/i.test(maker)) return is("camera", "camera");
  // "SHIP" is the web server inside TP-Link's Tapo and Kasa devices
  if (e.web.some((w) => /^SHIP\b/.test(w.web?.server ?? ""))) return is("iot", "smart_home", "TP-Link Tapo/Kasa");
  // Seongji makes the Wi-Fi module of Samsung air conditioners and appliances
  if (/Seongji/i.test(maker)) return is("iot", "smart_home", "Samsung (Seongji)");
  if (has(svc, /_matter|_hap|_meshcop/) || /Espressif|Meross|Tuya|Shelly|Allterco|Sonoff|ITEAD|Signify|Philips Lighting|Xiaomi|Aqara|Lumi|Tasmota|Seeed/i.test(maker))
    return is("iot", "smart_home");
  if (p(3389) || e.netbios || p(9182)) return is("pc", "windows_pc");
  if (p(22) && /OpenSSH/i.test(e.ssh ?? "")) return is("server", "linux", e.ssh?.match(/Ubuntu|Debian|Raspbian|FreeBSD/)?.[0] ?? null);
  if (/TP-?Link|Netgear|Ubiquiti|MikroTik|Arcadyan|Sagemcom|ZTE|Huawei|AVM/i.test(maker) && (p(80) || p(443))) return is("network", "network_gear");
  if (/Apple/i.test(maker)) return is("pc", "mac", "Apple");
  if (/Samsung|LG Electronics|Sony|Hisense|TCL|Philips|Vestel/i.test(maker)) return is("tv", "tv_or_phone");
  if (isRandomMac(e.mac) && has(svc, ANDROID)) return is("phone", "android", null);
  if (isRandomMac(e.mac)) return is("phone", "private_mac", null);
  if (/Intel|Realtek|Liteon|AzureWave|Hon Hai|Murata|Qualcomm|MediaTek/i.test(maker)) return is("pc", "computer");
  return is("unknown", "unknown");
}

/** Machine-made names: hex ids, UUIDs, "linux", "Android_xxxx", service instance paths. */
const JUNK_NAME = /^(?:[0-9a-f-]{12,}|linux(?:-\d+)?|spotifyconnect|android_\w+|localhost|nearby-presence-.*|spotify (?:desktop launcher|group session)|[a-z0-9]{14,}|\d+)$|\._|^\W*$/i;

/** Tidies an announced name: drops "[mac]", "(ip)", "(FTP)" and the like; null if it is machine-made. */
export function tidyName(raw: string | null | undefined): string | null {
  const n = clean(raw?.replace(/\s*[\[(][^\])]*[\])]\s*/g, " ").replace(/\s*#\d+$/, ""), 60);
  return n && !JUNK_NAME.test(n) ? n : null;
}

/** A maker name without the legal suffixes. */
function short(maker: string): string {
  return maker.replace(/[,.]?\s*(Co\.?,?\s*Ltd\.?|Inc\.?|Corporation|Corp\.?|Limited|GmbH|LLC|Ltd\.?|Systems|Technologies|Technology|Electronics|COMPUTER|Industry Company|Corporate|Tech)\b\.?/gi, "").replace(/\s{2,}/g, " ").trim();
}

/** The kind (icon, group) that goes with each `what`. */
const WHAT_KIND: Record<LanWhat, LanKind> = {
  router: "router", network_gear: "network", hyperv_vm: "vm", printer: "printer", nas: "nas", home_assistant: "server",
  cast_tv: "tv", airplay_tv: "tv", tv_or_phone: "tv", sonos: "speaker", echo: "speaker", amazon_device: "speaker",
  spotify_speaker: "speaker", iphone: "phone", alarm: "iot", camera: "camera", smart_home: "iot", windows_pc: "pc",
  linux: "server", mac: "pc", android: "phone", private_mac: "phone", computer: "pc", unknown: "unknown",
};

/**
 * What the settings say about a scanned device: its machine (your label, the
 * machine's LAN address, or a machine's name among the names it announces),
 * and your name, type and note for it. Applied when the state is served, so an
 * edit shows at once.
 */
export function applyLanSettings(d: LanDevice, s: Settings): LanDevice {
  const label = s.lanLabels[d.mac];
  const byIp = s.hosts.find((h) => h.lanIp === d.ip)?.id;
  const byName = d.names.map((n) => n.toLowerCase().split(".")[0]).find((n) => s.hosts.some((h) => h.id === n));
  const host = label?.host ?? byIp ?? byName ?? null;
  const what = label?.what ?? d.what;
  let kind = label?.what ? WHAT_KIND[label.what] : (WHAT_KIND[d.what] ?? d.kind);
  // a machine of yours is no phone or speaker, whatever its MAC says
  if (!label?.what && host && ["unknown", "phone", "iot", "tv", "speaker"].includes(kind)) kind = "server";
  // best first: your name, Home Assistant's, what it announces, what it once announced
  const known = [label?.name, d.ha?.name, ...(d.names.length ? d.names : (d.past?.names ?? []))].filter((n): n is string => !!n);
  const names = known.filter((n, i) => known.findIndex((x) => x.toLowerCase() === n.toLowerCase()) === i);
  return { ...d, host, what, kind, names, note: label?.note ?? null, labelled: Boolean(label) };
}

// --- the scan -------------------------------------------------------------------------------

export interface LanScan {
  devices: LanDevice[];
  durationMs: number;
}

export async function scanLan(cidr: string): Promise<LanScan> {
  const started = Date.now();
  const all = hostsOf(cidr);
  const makers = await loadOuis();
  // Discovery: any answer (open or refused) is somebody; the connect attempt
  // also makes the kernel ARP every address, so silent hosts show up in the table.
  const answered = new Set<string>();
  await pool(all, 96, async (ip) => {
    const r = await tcp(ip, 80, 700);
    if (r !== "timeout") answered.add(ip);
  });
  const arp = readArp(cidr);
  const self = selfIn(cidr);
  if (self) arp.set(...self);
  const ips = [...new Set([...arp.keys(), ...answered])].filter((ip) => arp.has(ip));
  const [mdns, upnp, nb] = await Promise.all([mdnsBrowse(3000), ssdpSearch(2500), netbiosNames(ips, 2000)]);

  const ports = Object.keys(PORTS).map(Number);
  const gateway = defaultGateway();
  const devices = await pool(ips, 6, async (ip): Promise<LanDevice> => {
    const states = await pool(ports, 12, (port) => tcp(ip, port, 900));
    const open = ports.filter((_, i) => states[i] === "open");
    const portInfo: LanPort[] = await pool(open, 4, async (port) => {
      const entry: LanPort = { port, service: PORTS[port] ?? String(port), web: null, banner: null };
      if (WEB_PORTS.has(port)) entry.web = await webInfo(ip, port);
      if (port === 22) entry.banner = await sshBanner(ip);
      if (TLS_PORTS.has(port) && !entry.web?.cert) {
        const cert = await tlsCert(ip, port);
        if (cert) entry.web = { ...(entry.web ?? { status: 0, title: null, server: null, redirect: null }), cert };
      }
      return entry;
    });
    const mac = arp.get(ip)!;
    const m = mdns.get(ip);
    const u = upnp.get(ip);
    const maker = isRandomMac(mac) ? null : makerOf(mac, makers);
    const names = [u?.friendlyName, ...(m?.instances ?? []), nb.get(ip), ...(m?.names ?? [])]
      .map(tidyName)
      .filter((n): n is string => !!n)
      .filter((n, i, a) => a.findIndex((x) => x.toLowerCase() === n.toLowerCase()) === i);
    const { kind, what, brand } = classify({
      ip, mac, maker, gateway: ip === gateway, ports: open, mdns: m, upnp: u, netbios: nb.get(ip),
      web: portInfo, ssh: portInfo.find((x) => x.port === 22)?.banner ?? null,
    });
    // A server's UPnP model is whatever software answers on it (a deCONZ gateway says "Hue bridge").
    const serverish = open.some((p) => p === 22 || p === 445);
    const model = clean(m?.txt.get("md") ?? m?.txt.get("model") ?? m?.txt.get("ty") ?? (serverish ? null : u?.model) ?? null, 60);
    return {
      mac,
      ip,
      maker,
      randomMac: isRandomMac(mac),
      names: names.slice(0, 8),
      kind,
      what,
      brand,
      model,
      host: null,
      ports: portInfo,
      services: [...(m?.services ?? [])].slice(0, 12),
      firstSeen: started,
      lastSeen: started,
      online: true,
      note: null,
      labelled: false,
    };
  });
  return { devices, durationMs: Date.now() - started };
}

// --- memory of the devices ------------------------------------------------------------------

/** Devices not seen for this long are forgotten. */
export const LAN_FORGET_MS = 30 * 86400_000;
/** An unchanged device is written again only this often (to keep its lastSeen roughly right on disk). */
export const LAN_RESAVE_MS = 6 * 3600_000;

/** What is worth saving again when it changes (not the timestamps). */
export const lanKey = (d: LanDevice) => JSON.stringify({ ...d, firstSeen: 0, lastSeen: 0, online: false, presence: null });

/** Types that only say "something": an earlier, better answer for the same MAC is kept. */
const VAGUE = new Set<LanWhat>(["unknown", "private_mac", "computer"]);
const PAST_MAX = 12;
const union = <T>(a: T[], b: T[]) => [...new Set([...a, ...b])].slice(0, PAST_MAX);

/** Everything a device has shown so far, this record included. */
export function pastOf(old: LanPast | undefined, d: LanDevice): LanPast {
  const names = [...d.names, ...(old?.names ?? [])].map(tidyName).filter((n): n is string => !!n);
  return {
    names: union(names, []),
    services: union(d.services, old?.services ?? []).sort(),
    ports: union(d.ports.map((p) => p.port), old?.ports ?? []).sort((a, b) => a - b),
  };
}

/** The name Windows gives itself when nobody chooses one. */
const WINDOWS_NAME = /^(DESKTOP|LAPTOP)-[A-Z0-9]{7}$/;

/**
 * What all the scans together say. A phone announces Google's services only at
 * times: once is enough. And the Spotify app makes a PC look like a speaker.
 */
export function hinted(d: LanDevice): LanDevice {
  if (d.what === "private_mac" && has(d.past?.services, ANDROID)) return { ...d, what: "android" };
  const speaker = d.what === "spotify_speaker";
  if ((speaker || VAGUE.has(d.what)) && has(d.past?.names, WINDOWS_NAME)) return { ...d, what: "windows_pc", kind: "pc" };
  // Intel makes network cards for computers, not for speakers
  if (speaker && /^Intel\b/i.test(d.maker ?? "")) return { ...d, what: "computer", kind: "pc" };
  return d;
}

/** Adds to a scanned device what earlier scans knew about it. */
function recall(d: LanDevice, old: LanDevice | undefined): LanDevice {
  const past = pastOf(old?.past, d);
  if (!old) return { ...d, past };
  // a Mac asleep still answers NetBIOS, like a Windows PC
  const keep = (VAGUE.has(d.what) && !VAGUE.has(old.what)) || (d.what === "windows_pc" && old.what === "mac");
  return { ...d, ...(keep ? { what: old.what, kind: old.kind, brand: old.brand } : {}), model: d.model ?? old.model, past };
}

/** Attaches Home Assistant's entry to each device; null = not configured. */
export function withHa(devices: LanDevice[], ha: Map<string, LanHa> | null): LanDevice[] {
  return devices.map((d) => {
    const entry = ha?.get(d.mac) ?? null;
    const what = entry && d.what === "unknown" ? "smart_home" : d.what;
    return { ...d, ha: entry, what, kind: WHAT_KIND[what] };
  });
}

/**
 * Folds a scan into what was known: firstSeen is kept, devices that did not
 * answer stay (offline) until LAN_FORGET_MS, and `fresh` lists MACs never seen before.
 */
export function mergeLan(prev: LanDevice[], found: LanDevice[], now: number): { devices: LanDevice[]; fresh: LanDevice[] } {
  const byMac = new Map(prev.map((d) => [d.mac, d]));
  const fresh: LanDevice[] = [];
  const seen = new Set<string>();
  const devices: LanDevice[] = [];
  for (const d of found) {
    const old = byMac.get(d.mac);
    const known = { ...hinted(recall(d, old)), firstSeen: old?.firstSeen ?? now, lastSeen: now, online: true };
    if (!old) fresh.push(known);
    seen.add(d.mac);
    devices.push(known);
  }
  for (const d of prev) {
    if (seen.has(d.mac) || now - d.lastSeen > LAN_FORGET_MS) continue;
    devices.push({ ...d, online: false });
  }
  return { devices: sortLan(devices), fresh };
}

const ipNum = (ip: string) => ipToInt(ip);

/** Online first, then by address. */
export function sortLan(list: LanDevice[]): LanDevice[] {
  return [...list].sort((a, b) => Number(b.online) - Number(a.online) || ipNum(a.ip) - ipNum(b.ip));
}
