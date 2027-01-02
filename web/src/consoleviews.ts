// What the console lists: a view for each kind of thing there is in the state,
// each with its columns and rows. Everything the map or its panel shows has a
// row here (e2e/console.test.ts checks it against the server's state).

import { fixAction, fixUrgent, hasCves } from "../../shared/fix.ts";
import { isReady, waitingPulls } from "../../shared/pulls.ts";
import { quotaLevel, quotaPace } from "../../shared/quotas.ts";
import type { Alert, Container, HoloState, HostState, LanDevice, Quota, QuotaLimit, Session, Snoozed } from "../../shared/types.ts";
import { esc } from "./editor.ts";
import { eventGroup, eventKey, eventPick, foldEvents } from "./eventlog.ts";
import { DISK_SOON_DAYS, fillingUp, forecastNote, healthKind, healthText, staleText, tunnelText } from "./health.ts";
import { ago, count, duration, fixShort, fixText, getLang, t, tEvent, tFaction, tHostRole, tLanKind, tLevel, tSessionState, tWhat, updateKind, worstText } from "./i18n.ts";
import { lanName, lanRealName, lanTitles, newLanDevices } from "./landevices.ts";
import { gaugeLevel, memNormal } from "./levels.ts";
import { mergeButton } from "./mergeview.ts";
import { plain } from "./query.ts";
import { lowQuotaTexts, nextJobText, quotaError, quotaName, quotaPaceText, quotaUsed, quotaWindow } from "./quotas.ts";
import { checksHtml, pullAuthor, pullLink, pullNotes, size, spareMb, worktreeName, worktreeNotes, worktreesChip } from "./repos.ts";
import { factionColor, pickKey, statusKey } from "./scene.ts";
import { putOffUntil, snoozeAlert, snoozeUpdate, wakeButton } from "./snoozeview.ts";
import { failingSources, sourceName, sourceNote, sourceStale, unasked } from "./sources.ts";
import { barsPath, trendOf } from "./trends.ts";

export const VIEWS = ["home", "sessions", "containers", "machines", "alerts", "cves", "updates", "sites", "lan", "log", "health", "pulls", "worktrees", "quotas", "sources"] as const;
export type ViewId = (typeof VIEWS)[number];

/** The entries of the console's menu: a list each, but for the AI tools, whose quotas and sessions go together. */
export const TABS = ["home", "ai", "containers", "machines", "alerts", "cves", "updates", "sites", "lan", "log", "health", "pulls", "worktrees", "sources"] as const;
export type TabId = (typeof TABS)[number];

/** The lists of an entry, from top to bottom. */
export const listsOf = (tab: TabId): readonly ViewId[] => (tab === "ai" ? ["quotas", "sessions"] : [tab]);
export const tabOf = (v: ViewId | TabId): TabId => (v === "sessions" || v === "quotas" ? "ai" : v);
export const tabTitle = (tab: TabId): string => (tab === "ai" ? t("cxAi") : viewTitle(tab));

/** Other names a view answers to after ":", in both languages. */
export const ALIASES: Record<ViewId, string[]> = {
  home: ["inicio", "resumen", "overview", "now"],
  sessions: ["sesiones", "ses", "claude", "pilots", "pilotos"],
  containers: ["contenedores", "docker", "ps", "droids", "droides"],
  machines: ["maquinas", "hosts", "nodes"],
  alerts: ["alertas"],
  cves: ["cve", "vulns", "vulnerabilidades"],
  updates: ["actualizaciones", "upd"],
  sites: ["webs", "rutas", "routes"],
  lan: ["red", "network", "devices", "equipos"],
  log: ["registro", "events", "eventos"],
  health: ["copias", "backups", "discos", "certs", "caducidades", "expiries", "reinicios", "reboots", "salud"],
  pulls: ["prs", "pr"],
  worktrees: ["wt"],
  quotas: ["cuotas", "fuel", "combustible"],
  sources: ["fuentes"],
};

export const viewTitle = (v: ViewId): string =>
  t(({ home: "cxHome", sessions: "sessions", containers: "containers", machines: "textMachines", alerts: "alerts", cves: "cxCves", updates: "updates", sites: "cxSites", lan: "textLan", log: "tabLog", health: "cxHealth", pulls: "pullsTitle", worktrees: "wtTitle", quotas: "quotaTitle", sources: "cxSources" } as const)[v]);

/** A list as a page or as something to jump to: "view:<list>", or "view:<list>#<row>" for one of its rows. */
export const viewPage = (id: ViewId, key?: string): string => `view:${id}${key === undefined ? "" : `#${key}`}`;

export function parseView(page: string | null): { id: ViewId; key: string | null } | null {
  if (!page?.startsWith("view:")) return null;
  const cut = page.indexOf("#");
  const id = page.slice(5, cut < 0 ? undefined : cut);
  return (VIEWS as readonly string[]).includes(id) ? { id: id as ViewId, key: cut < 0 ? null : page.slice(cut + 1) } : null;
}

export type Tone = "bad" | "warn" | "gold" | "upd" | "ok" | "off" | "";

export interface Cell {
  html: string;
  text: string;
  sort: string | number | null;
  /** The figure "id>…" compares, when it is not the one it is sorted by: ages in seconds, null for a mere order. */
  num?: number | null;
}

export interface Column {
  id: string;
  label: string;
  /** Width in characters; one without it takes what is left. */
  w?: number;
  /** 1 goes first when there is no room for all, then 2, then 3. */
  drop?: 1 | 2 | 3;
  /** Not shown, but "id:…" finds it. */
  hidden?: boolean;
  /** What it says means nothing without its name: a phone, which has no header, writes it before. */
  named?: boolean;
}

export interface Row {
  key: string;
  cells: Record<string, Cell>;
  tone: Tone;
  /** Its card, the same one the map opens. Without it, a plain one with every column. */
  pick?: string;
  /** Where "open" leads. */
  url?: string;
  copy?: string;
  /** Buttons of its own (put off, bring back). */
  acts?: string;
  /** Said by nobody on screen, but found when searching. */
  more?: string;
  /** Overview only: the box it is in, its line, and the view it stands for. */
  box?: Box;
  go?: ViewId;
}

export type Box = "now" | "machines" | "sessions" | "quotas" | "log";

export interface View {
  columns: Column[];
  rows: Row[];
  /** A line over the list. */
  note?: string;
  empty: string;
}

/** The column called like that, by its id or by its name on screen. */
export const columnOf = (columns: Column[], name: string): string | null =>
  (columns.find((k) => k.id === name || (k.label && plain(k.label).replace(/[^\p{L}\p{N}]/gu, "") === name)) ?? null)?.id ?? null;

/** What a row answers to when filtering. */
export const searchable = (r: Row) => ({
  text: plain(`${Object.values(r.cells).map((x) => x.text).join(" ")} ${r.more ?? ""}`),
  field: (id: string) => {
    const cell = r.cells[id];
    return cell ? { text: cell.text, num: cell.num !== undefined ? cell.num : typeof cell.sort === "number" ? cell.sort : null } : null;
  },
});

/** The words in a piece of HTML of ours. */
const strip = (html: string) =>
  html.replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]!);

const c = (text: string | null | undefined, sort?: string | number | null): Cell => ({ html: esc(text ?? ""), text: text ?? "", sort: sort === undefined ? (text ?? "").toLowerCase() : sort });
const h = (html: string, sort?: string | number | null): Cell => {
  // the mark before a word is only for the eyes
  const text = strip(html).replace(/^[●○■▲☾⛔]\s*/u, "");
  return { html, text, sort: sort === undefined ? text.toLowerCase() : sort };
};
/** A cell sorted by a rank that is not a figure of its own. */
const ranked = (cell: Cell, sort: number): Cell => ({ ...cell, sort, num: null });
const tone = (cls: Tone, text: string) => `<span class="cx-${cls || "plain"}">${esc(text)}</span>`;
const dim = (text: string) => (text ? `<span class="cx-dim">${esc(text)}</span>` : "");
/** "3 min ago", newest first when sorted. */
const when = (at: number | null): Cell => ({ html: dim(ago(at)), text: ago(at), sort: at === null ? null : -at, num: at === null ? null : (Date.now() - at) / 1000 });

const firing = (a: Alert) => a.state === "Alerting";
const stopped = (x: Container) => x.status !== "running";
const shortUrl = (u: string) => u.replace(/^https?:\/\//, "");
const SESSION_ORDER = { waiting: 0, busy: 1, idle: 2, offline: 3, ended: 4 } as const;
const SESSION_MARK = { waiting: "!", busy: "▶", idle: "○", offline: "–", ended: "✓" } as const;
const SESSION_TONE = { waiting: "gold", busy: "upd", idle: "", offline: "off", ended: "off" } as const;
const LEVEL_ORDER = { critical: 0, warning: 1, info: 2 } as const;
const LEVEL_TONE = { critical: "bad", warning: "warn", info: "" } as const;
const GAUGE_TONE = { "": "", warn: "warn", crit: "bad" } as const;
const KIND_RANK: Record<string, number> = { major: 0, minor: 1, patch: 2 };
const resumeOf = (s: Session) => `claude --resume ${s.id}`;
const scheme = (port: number, cert: unknown) => (cert || [443, 5001, 8443].includes(port) ? "https" : "http");
const allContainers = (st: HoloState) => st.hosts.flatMap((x) => x.containers);
/** Containers of a machine that is down are its problem, not theirs. */
const downHosts = (st: HoloState) => new Set(st.hosts.filter((x) => x.up === false).map((x) => x.id));
const tagText = (tag: string) => (tag === "digest" ? t("digest") : tag);

/** A bar of blocks with its figure, 0 to 1; `pace` puts a mark on it. */
function gauge(v: number | null, cls: "" | "warn" | "crit", opts: { text?: string; pace?: number | null; label?: string } = {}): string {
  if (v === null) return dim("—");
  const mark = opts.pace == null ? "" : `<u style="--p:${opts.pace.toFixed(3)}"></u>`;
  return `<span class="cx-g ${cls}">${opts.label ? `<s>${esc(opts.label)}</s>` : ""}<i style="--v:${Math.min(1, Math.max(0, v)).toFixed(3)}">${mark}</i><b>${esc(opts.text ?? `${Math.round(v * 100)}%`)}</b></span>`;
}

/** Its CPU over the last 24 h. */
function spark(id: string): string {
  const cpu = trendOf(id)?.cpu;
  return cpu?.some((v) => v !== null) ? `<svg class="cx-spark" viewBox="0 0 ${cpu.length} 24" preserveAspectRatio="none" role="img" aria-label="${esc(`${t("cpu")}, ${t("last24")}`)}"><path d="${barsPath(cpu)}"/></svg>` : "";
}

// --- one builder for each kind of thing ---------------------------------------------------

function sessionRow(s: Session): Row {
  const pr = s.pr ? `${pullLink(s.pr)}${s.pr.state ? ` <span class="pr-${s.pr.state}">${esc(t(({ open: "prOpen", draft: "prDraft", merged: "prMerged", closed: "prClosed" } as const)[s.pr.state]))}</span>` : ""}${s.pr.state === "merged" ? "" : ` ${checksHtml(s.pr.checks)}`}` : "";
  const order = s.state === "waiting" && s.message ? s.message : (s.lastPrompt ?? s.mission ?? "");
  return {
    key: `s:${s.key}`,
    pick: `s:${s.key}`,
    tone: SESSION_TONE[s.state],
    cells: {
      state: { html: `<span class="cx-mark">${SESSION_MARK[s.state]}</span> ${esc(tSessionState(s.state))}`, text: tSessionState(s.state), sort: SESSION_ORDER[s.state], num: null },
      name: c(s.name),
      host: c(s.host),
      project: c(s.project),
      since: when(s.stateSince),
      rc: h(`<span class="cx-rc ${s.rc === true ? "on" : s.rc === false ? "off" : ""}" title="${esc(t(s.rc === true ? "rc" : s.rc === false ? "noRc" : "rcUnknown"))}">${s.rc === true ? "RC" : s.rc === false ? "no" : "?"}</span>`),
      pr: h(pr, s.pr?.number ?? null),
      order: h(s.state === "waiting" && s.message ? tone("gold", order) : esc(order)),
    },
    url: s.rc ? (s.rcUrl ?? "https://claude.ai/code") : undefined,
    copy: resumeOf(s),
    more: [s.mission, s.lastPrompt, s.message, s.pr?.repo, s.id, s.kind].filter(Boolean).join(" "),
  };
}

const containerTone = (x: Container, down: Set<string>): Tone => (stopped(x) ? (down.has(x.host) ? "off" : "warn") : fixUrgent(x) ? "bad" : fixAction(x) ? "warn" : "");

/** What can be said of its CVEs in a cell: "2/5" criticals and highs. */
function cveCell(x: Container): Cell {
  const v = x.vulns;
  if (!v) return h(dim("—"), null);
  const cls = fixUrgent(x) ? "bad" : fixAction(x) ? "warn" : "dim";
  return { ...h(hasCves(x) ? `<span class="cx-${cls}" title="${esc(worstText(x))}">${v.critical}<span class="cx-dim">/</span>${v.high}${v.exploited ? " KEV" : ""}</span>` : dim("0"), v.critical * 1000 + v.high), num: v.critical + v.high };
}

function containerRow(x: Container, down: Set<string>, stale: boolean): Row {
  return {
    key: `c:${x.host}/${x.name}`,
    pick: `c:${x.host}/${x.name}`,
    tone: containerTone(x, down) || (stale ? "off" : ""),
    cells: {
      name: c(x.name),
      host: c(x.host),
      state: h(stopped(x) ? tone("warn", `■ ${t(statusKey(x.status))}`) : `<span class="cx-ok">●</span> ${esc(t(statusKey(x.status)))}`),
      update: x.update ? ranked(h(`<span class="cx-upd">▲ ${esc(tagText(x.update.tag))}</span>`), KIND_RANK[x.update.kind] ?? 3) : c("", null),
      cve: cveCell(x),
      type: h(`<span class="cx-fac" style="--c:${factionColor(x.faction)}">■</span> ${esc(tFaction(x.faction))}`),
      image: h(`${esc(x.image)}${x.tag ? `<span class="cx-dim">:</span><b>${esc(x.tag)}</b>` : ""}`),
      stack: c(x.stack),
    },
    copy: `${x.image}${x.tag ? `:${x.tag}` : ""}`,
    acts: snoozeUpdate(x),
    more: x.faction,
  };
}

function hostNotes(st: HoloState, x: HostState): string {
  const trend = trendOf(x.id);
  const forecast = trend?.forecast;
  const note = trend ? forecastNote(trend) : "";
  const alerts = x.alerts.filter(firing).filter((a) => a.level !== "info");
  const cves = x.containers.filter(fixUrgent).length;
  const ups = x.containers.filter((k) => k.update).length;
  const ailing = st.health.filter((i) => i.host === x.id && i.level !== "ok");
  return [
    alerts.length ? tone(alerts.some((a) => a.level === "critical") ? "bad" : "warn", `⚠ ${count(alerts.length, "cxAlert", "alertsN")}`) : "",
    cves ? tone("bad", `${cves} ${t("fixableCves")}`) : "",
    staleText(x) ? tone("warn", staleText(x)!) : "",
    tunnelText(x) ? tone("warn", tunnelText(x)!) : "",
    ...ailing.map((i) => tone(i.level === "bad" ? "bad" : "warn", `${healthKind(i)}: ${healthText(i)}`)),
    forecast ? tone(forecast.days < DISK_SOON_DAYS ? "warn" : "", `${t("diskSoon").replace("{d}", String(forecast.days))} (${forecast.mount})${note ? ` · ${note}` : ""}`) : trend?.forecastAt === null ? dim(note) : "",
    ups ? tone("upd", `▲ ${ups}`) : "",
    x.gpu ? esc(`GPU ${x.gpu.load === null ? "—" : `${Math.round(x.gpu.load * 100)}%`}${x.gpu.tempC !== null ? ` ${x.gpu.tempC} °C` : ""}`) : "",
    x.tunnelConnections !== null ? tone(x.tunnelConnections ? "" : "bad", `${t("tunnel")} ×${x.tunnelConnections}`) : "",
  ].filter(Boolean).join(` ${dim("·")} `);
}

function hostTone(x: HostState): Tone {
  if (x.up === false || x.tunnelConnections === 0 || x.alerts.some((a) => firing(a) && a.level === "critical")) return "bad";
  return x.containersStale !== null || x.tunnelStale !== null || x.alerts.some((a) => firing(a) && a.level === "warning") || x.containers.some(stopped) ? "warn" : "";
}

function hostRow(st: HoloState, x: HostState): Row {
  const running = x.containers.filter((k) => !stopped(k)).length;
  const onLan = st.lan.some((d) => d.online && d.host === x.id);
  const state = x.up === false ? tone("bad", `■ ${t("down")}`) : x.up ? `<span class="cx-ok">●</span> ${esc(t("up"))}` : onLan ? `<span class="cx-ok">○</span> ${esc(t("onLan"))}` : dim(`○ ${t("unknown")}`);
  const level = (v: number | null, normal: number | null = null) => gaugeLevel(v, normal);
  const pct = (v: number | null) => (v === null ? null : v * 100);
  return {
    key: `h:${x.id}`,
    pick: `h:${x.id}`,
    tone: hostTone(x),
    cells: {
      name: h(`<b>${esc(x.id)}</b>`),
      state: h(state),
      cpu: h(gauge(x.cpu, level(x.cpu)), pct(x.cpu)),
      ram: h(gauge(x.mem, level(x.mem, memNormal(st, x.id))), pct(x.mem)),
      disk: h(gauge(x.disk, level(x.disk)), pct(x.disk)),
      trend: h(spark(x.id), null),
      containers: x.containersStale !== null ? h(tone("warn", "?"), null) : x.containers.length ? h(`<span class="${running < x.containers.length ? "cx-warn" : ""}">${running}/${x.containers.length}</span>`, x.containers.length) : c("", null),
      uptime: h(x.uptimeS === null ? "" : dim(duration(x.uptimeS)), x.uptimeS),
      role: c(tHostRole(x.id)),
      notes: h(hostNotes(st, x)),
    },
    copy: x.id,
  };
}

function alertRow(a: Alert): Row {
  const since = a.since ? Date.parse(a.since) : null;
  return {
    key: `alert:${a.id}`,
    pick: `a:${a.host ?? ""}`,
    tone: firing(a) ? LEVEL_TONE[a.level] : "off",
    cells: {
      level: { html: tone(LEVEL_TONE[a.level], tLevel(a.level)), text: tLevel(a.level), sort: LEVEL_ORDER[a.level], num: null },
      name: h(`<b>${esc(a.name)}</b>`),
      host: a.host ? c(a.host) : h(dim(t("stray"))),
      state: c(t(firing(a) ? "cxFiring" : "pending")),
      since: when(since),
      summary: c(a.summary),
    },
    copy: a.summary ? `${a.name}: ${a.summary}` : a.name,
    acts: snoozeAlert(a),
  };
}

const putOffNote = (s: Snoozed) => [putOffUntil(s), s.reason, `${s.user}, ${ago(s.at)}`].filter(Boolean).join(" · ");

function putOffAlertRow(s: Snoozed): Row {
  return {
    key: `put:${s.key}`,
    pick: s.host ? `a:${s.host}` : undefined,
    tone: "off",
    cells: { level: ranked(c("☾"), 3), name: c(s.subject), host: c(s.host), state: c(t("cxPutOff")), since: when(s.at), summary: c([putOffNote(s), s.detail].filter(Boolean).join(" · ")) },
    acts: wakeButton(s),
  };
}

function cveRow(x: Container): Row {
  const v = x.vulns!;
  return {
    key: `c:${x.host}/${x.name}`,
    pick: `c:${x.host}/${x.name}`,
    tone: fixUrgent(x) ? "bad" : fixAction(x) ? "warn" : "off",
    cells: {
      name: h(`<b>${esc(x.name)}</b>`),
      host: c(x.host),
      critical: h(v.critical ? tone(fixUrgent(x) ? "bad" : "", `${v.critical}`) : dim("0"), v.critical),
      patched: h(v.fixableCritical ? tone(fixUrgent(x) ? "bad" : "warn", `${v.fixableCritical}`) : dim("0"), v.fixableCritical),
      high: h(v.high ? String(v.high) : dim("0"), v.high),
      kev: h(v.exploited ? tone("bad", `KEV ${v.exploited}`) : "", v.exploited ?? 0),
      todo: h(fixAction(x) ? tone(fixUrgent(x) ? "bad" : "warn", fixText(x)) : dim(v.critical ? t("cxNoPatch") : t("cxOnlyHigh"))),
      image: c(`${x.image}:${x.tag}`),
    },
    copy: `${x.image}:${x.tag}`,
  };
}

function updateRow(x: Container & { update: NonNullable<Container["update"]> }): Row {
  return {
    key: `c:${x.host}/${x.name}`,
    pick: `c:${x.host}/${x.name}`,
    tone: x.update.kind === "major" ? "warn" : "upd",
    cells: {
      name: h(`<b>${esc(x.name)}</b>`),
      host: c(x.host),
      kind: ranked(h(`<span class="kind k-${esc(x.update.kind)}">${esc(updateKind(x.update.kind))}</span>`), KIND_RANK[x.update.kind] ?? 3),
      from: c(x.tag),
      to: h(`<span class="cx-upd">${esc(tagText(x.update.tag))}</span>`),
      image: c(x.image),
      notes: h(fixAction(x) ? tone(fixUrgent(x) ? "bad" : "warn", fixShort(x)) : ""),
    },
    copy: `${x.image}:${x.update.tag === "digest" ? x.tag : x.update.tag}`,
    acts: snoozeUpdate(x),
  };
}

function putOffUpdateRow(s: Snoozed): Row {
  const name = s.key.replace(/^update:/, "");
  return {
    key: `put:${s.key}`,
    pick: `c:${name}`,
    tone: "off",
    cells: { name: c(s.subject), host: c(s.host), kind: ranked(c(`☾ ${t("cxPutOff")}`), 4), from: c(""), to: c(tagText(s.detail)), image: c(""), notes: c(putOffNote(s)) },
    acts: wakeButton(s),
  };
}

function siteRow(r: HoloState["routes"][number]): Row {
  const cls: Tone = r.ok ? "" : r.blocked ? "warn" : r.ok === false ? "bad" : "off";
  const state = r.ok ? `<span class="cx-ok">●</span> ${esc(t("routeUp"))}` : r.blocked ? tone("warn", `⛔ ${t("routeBlocked")}`) : r.ok === false ? tone("bad", `■ ${t("routeDown")}`) : dim(`○ ${t("unknown")}`);
  return {
    key: `r:${r.url}`,
    pick: `r:${r.url}`,
    tone: cls,
    cells: {
      name: h(`<b>${esc(shortUrl(r.url))}</b>`),
      state: ranked(h(state), r.ok === false && !r.blocked ? 0 : r.blocked ? 1 : 2),
      http: h(r.status !== null ? esc(String(r.status)) : tone(cls, r.error ?? ""), r.status),
      ms: c(r.ms === null ? "" : `${r.ms} ms`, r.ms),
      host: c(r.host),
      checked: when(r.checkedAt),
    },
    url: r.url,
    copy: r.url,
  };
}

/** The first page it serves that says something, or any other. */
function lanUrl(d: LanDevice): string | undefined {
  const titles = lanTitles(d);
  const p = d.ports.find((x) => x.web?.title && titles.includes(x.web.title)) ?? d.ports.find((x) => x.web);
  return p ? `${scheme(p.port, p.web!.cert)}://${d.ip}:${p.port}/` : undefined;
}

function lanRow(d: LanDevice, fresh: boolean): Row {
  const titles = lanTitles(d);
  const serves = d.ports.map((p) => `${esc(p.web?.title && titles.includes(p.web.title) ? p.web.title : p.service)}<span class="cx-dim">:${p.port}</span>`).join(" ");
  const real = lanRealName(d);
  return {
    key: `l:${d.mac}`,
    pick: pickKey({ type: "lan", device: d }),
    tone: fresh ? "warn" : d.online ? "" : "off",
    cells: {
      name: h(`${real ? `<b>${esc(real)}</b>` : dim(t("noName"))}${fresh ? ` <span class="cx-new">${esc(t("lanNew"))}</span>` : ""}`),
      what: c(tWhat(d.what, d.brand)),
      ip: c(d.ip, d.ip.split(".").reduce((n, x) => n * 256 + Number(x), 0)),
      seen: d.online ? { html: `<span class="cx-ok">●</span> ${esc(t("now").toLowerCase())}`, text: t("now"), sort: -Infinity, num: 0 } : when(d.lastSeen),
      presence: h(d.presence ? gauge(d.presence.share, "") : "", d.presence ? d.presence.share * 100 : null),
      model: h(d.model || d.ha?.model ? esc(d.model ?? d.ha!.model!) : dim(d.randomMac ? t("lanRandomMac") : (d.maker ?? ""))),
      serves: h(serves),
      kind: c(tLanKind(d.kind)),
      mac: c(d.mac),
    },
    url: lanUrl(d),
    copy: d.ip,
    more: [...d.names, d.maker, d.note, ...d.services, d.ha?.name, d.ha?.area, ...d.ports.map((p) => p.banner)].filter(Boolean).join(" "),
  };
}

/** One for each language: making them is slow, and the log needs hundreds of dates. */
const stamps = new Map<string, Intl.DateTimeFormat>();
function stamp(at: number): string {
  const lang = getLang();
  if (!stamps.has(lang)) stamps.set(lang, new Intl.DateTimeFormat(lang, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }));
  return stamps.get(lang)!.format(at);
}

function logRows(st: HoloState): Row[] {
  return foldEvents(st.events).map(({ e, n, from, also }) => {
    const cls: Tone = e.kind === "alert_firing" ? (e.level === "critical" ? "bad" : e.level === "info" ? "" : "warn") : /^(container|host|route|tunnel)_down$|blockade_start/.test(e.kind) ? "bad" : e.kind === "session_waiting" ? "gold" : "";
    const times = also.length ? ` +${also.length}: ${[...new Set(also)].join(", ")}` : n > 1 ? ` ×${n} · ${duration((e.at - from) / 1000)}` : "";
    const time = stamp(e.at);
    const group = t(({ sessions: "logSessions", droids: "logDroids", web: "logWeb" } as const)[eventGroup(e)]);
    return {
      key: eventKey(e),
      pick: eventPick(e, st) ?? undefined,
      tone: cls,
      cells: {
        time: { html: dim(time), text: time, sort: -e.at, num: (Date.now() - e.at) / 1000 },
        type: h(dim(group)),
        host: c(e.host),
        event: h(`${tone(cls, tEvent(e.kind, e.subject, e.host, e.detail, e.level))}${dim(times)}`),
      },
      more: e.kind,
    };
  });
}

function quotaRows(st: HoloState): Row[] {
  const row = (q: Quota, l: QuotaLimit): Row => {
    const level = quotaLevel(l.left);
    const pace = quotaPace(l, Date.now());
    return {
      key: `q:${q.tool}:${l.scope}:${l.hours}`,
      tone: GAUGE_TONE[level],
      cells: {
        name: h(`<b>${esc(quotaName(q, l))}</b>`),
        window: { ...c(quotaWindow(l), l.hours), num: l.hours * 3600 },
        used: h(l.left === null ? dim(quotaUsed(l)) : gauge(1 - l.left, level, { text: quotaUsed(l), pace: pace === null ? null : 1 - pace }), l.left === null ? null : (1 - l.left) * 100),
        resets: { ...h(l.resetsAt === null ? "" : dim(duration(Math.max(0, (l.resetsAt - Date.now()) / 1000))), l.resetsAt), num: l.resetsAt === null ? null : (l.resetsAt - Date.now()) / 1000 },
        notes: h(q.error ? tone("warn", `${quotaError(q)} · ${q.error}`) : dim(quotaPaceText(l))),
        read: when(q.at),
      },
    };
  };
  return st.quotas.flatMap((q) => [
    ...q.limits.map((l) => row(q, l)),
    ...(q.error && !q.limits.length ? [{ key: `q:${q.tool}`, tone: "warn" as Tone, cells: { name: h(`<b>${esc(quotaName(q))}</b>`), window: c("", null), used: h(tone("warn", quotaError(q)), null), resets: c("", null), notes: c(q.error) } }] : []),
  ]);
}

// --- the overview ----------------------------------------------------------------------------

/** What needs doing, most urgent first: the same things as the chips of the header, one by one. */
function nowRows(st: HoloState): Row[] {
  const out: Row[] = [];
  const down = downHosts(st);
  const since = (kind: string, subject: string) => st.events.find((e) => e.kind === kind && e.subject === subject)?.at ?? null;
  const add = (key: string, cls: Tone, title: string, note: string, over: Partial<Row> = {}, mark = cls === "bad" ? "■" : cls === "gold" ? "!" : "▲") =>
    out.push({ key: `now:${key}`, tone: cls, box: "now", cells: { line: h(`<span class="cx-mark cx-${cls}">${mark}</span> <b>${esc(title)}</b> ${note}`) }, ...over });

  for (const s of st.sessions.filter((x) => x.state === "waiting")) {
    const r = sessionRow(s);
    add(r.key, "gold", `«${s.name}»`, `${esc(t("waitingMsg"))} ${dim([ago(s.stateSince), s.project, s.host].filter(Boolean).join(" · "))}${s.message ? ` ${tone("gold", s.message)}` : ""}`, { pick: r.pick, url: r.url, copy: r.copy });
  }
  for (const x of st.hosts.filter((k) => k.up === false)) add(`h:${x.id}`, "bad", x.id, `${esc(t("hostDownFor"))} ${dim([ago(since("host_down", x.id)), tHostRole(x.id)].filter(Boolean).join(" · "))}`, { pick: `h:${x.id}` });
  for (const r of st.routes.filter((k) => k.ok === false && !k.blocked)) add(`r:${r.url}`, "bad", shortUrl(r.url), `${esc(t("routeDown"))} ${dim(r.error ?? String(r.status ?? ""))}`, { pick: `r:${r.url}`, url: r.url, copy: r.url });
  for (const x of st.hosts.filter((k) => k.tunnelConnections === 0)) add(`tunnel:${x.id}`, "bad", `${t("tunnel")} ${x.id}`, "×0", { pick: `h:${x.id}` });
  const alerts = [...st.hosts.flatMap((x) => x.alerts), ...st.strayAlerts].filter((a) => firing(a) && a.level !== "info").sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  for (const a of alerts) {
    const r = alertRow(a);
    add(r.key, r.tone, a.name, `${dim([tLevel(a.level), a.host ?? t("stray"), a.since ? ago(Date.parse(a.since)) : ""].filter(Boolean).join(" · "))} ${esc(a.summary)}`, { pick: r.pick, acts: r.acts, copy: r.copy });
  }
  if (st.routes.some((r) => r.blocked)) add("blockade", "warn", t("blockade"), dim(t("blockadeHint")), { pick: "g" }, "⛔");
  const pickOf = (x: Container) => ({ pick: `c:${x.host}/${x.name}`, copy: `${x.image}:${x.tag}` });
  for (const x of allContainers(st).filter((k) => stopped(k) && !down.has(k.host))) add(`stopped:${x.host}/${x.name}`, "warn", x.name, `${esc(t(statusKey(x.status)))} ${dim(x.host)}`, pickOf(x), "■");
  for (const x of allContainers(st).filter(fixUrgent)) add(`cve:${x.host}/${x.name}`, "bad", x.name, `${esc(worstText(x))} ${dim(x.host)} ${tone("bad", fixText(x))}`, pickOf(x), "☣");
  for (const x of st.hosts.filter((k) => k.up !== false && k.containersStale !== null)) add(`stale:${x.id}`, "warn", x.id, esc(staleText(x)), { pick: `h:${x.id}` });
  for (const x of st.hosts.filter((k) => k.tunnelStale !== null)) add(`tstale:${x.id}`, "warn", x.id, esc(tunnelText(x)), { pick: `h:${x.id}` });
  for (const i of st.health.filter((k) => k.level !== "ok")) add(`health:${i.id}`, i.level === "bad" ? "bad" : "warn", `${healthKind(i)}: ${i.subject}`, dim(healthText(i)), i.host ? { pick: `h:${i.host}` } : { go: "health" });
  for (const f of fillingUp(st)) add(`fill:${f.host}`, "warn", f.host, `${esc(t("diskSoon").replace("{d}", String(f.days)))} ${dim(`${f.mount} · ${t("diskPace").replace("{g}", String(f.gibPerDay))}`)}`, { pick: `h:${f.host}` });
  for (const p of waitingPulls(st)) add(`pr:${p.url}`, "warn", `${p.repo.split("/")[1]} #${p.number}`, `${esc(p.title)} ${dim("·")} ${pullNotes(p).join(" · ")}`, { url: p.url, copy: p.url, go: "pulls", acts: mergeButton(p, st) });
  for (const q of lowQuotaTexts(st)) add(`quota:${q.title}`, "warn", q.title, dim(q.note), { go: "quotas" });
  const forgotten = worktreesChip(st);
  if (forgotten) add("worktrees", "warn", strip(forgotten), dim(t("cxSpare")), { go: "worktrees" });
  for (const d of newLanDevices(st.lan)) add(`l:${d.mac}`, "warn", lanName(d), `${esc(t("lanNewChip"))} ${dim(`${tWhat(d.what, d.brand)} · ${d.ip}`)}`, { pick: `l:${d.mac}`, copy: d.ip });
  for (const k of failingSources(st)) add(`src:${k}`, "warn", `${sourceName(k)}: ${t("stale")}`, dim([st.sources[k].error, st.sources[k].at ? `${t("dataFrom")} ${ago(st.sources[k].at)}` : ""].filter(Boolean).join(" · ")), { go: "sources" });
  if (!st.settings.hosts.length) add("empty", "warn", t("noHostsYet"), "");
  return out;
}

function homeRows(st: HoloState): Row[] {
  const boxed = (box: Box, go: ViewId, r: Row, line: string): Row => ({ ...r, key: `${box}:${r.key}`, box, go, cells: { line: h(line) } });
  const level = (x: HostState) => [gauge(x.cpu, gaugeLevel(x.cpu), { label: t("cpu") }), gauge(x.mem, gaugeLevel(x.mem, memNormal(st, x.id)), { label: t("ram") }), gauge(x.disk, gaugeLevel(x.disk), { label: t("disk") })].join("");
  const live = st.sessions.filter((s) => s.state === "busy" || s.state === "waiting" || s.state === "idle").sort((a, b) => SESSION_ORDER[a.state] - SESSION_ORDER[b.state] || (b.stateSince ?? 0) - (a.stateSince ?? 0));
  return [
    ...nowRows(st),
    ...st.hosts.map((x) => {
      const r = hostRow(st, x);
      return boxed("machines", "machines", r, `<span class="cx-hn"><span class="cx-mark cx-${x.up === false ? "bad" : x.up ? r.tone || "ok" : "dim"}">${x.up ? "●" : x.up === false ? "■" : "○"}</span> <b>${esc(x.id)}</b></span><span class="cx-hg">${level(x)}</span><span class="cx-ht">${spark(x.id)}</span><span class="cx-hc">${r.cells.containers.html}</span>`);
    }),
    ...live.slice(0, 8).map((s) => {
      const r = sessionRow(s);
      return boxed("sessions", "sessions", r, `<span class="cx-mark cx-${r.tone || "plain"}">${SESSION_MARK[s.state]}</span> <b>${esc(s.name)}</b> ${dim([ago(s.stateSince), s.project, s.host].filter(Boolean).join(" · "))}`);
    }),
    ...quotaRows(st).map((r) => boxed("quotas", "quotas", r, `<span class="cx-qn">${r.cells.name.html} ${dim(r.cells.window.text)}</span>${r.cells.used.html}`)),
    ...logRows(st).slice(0, 10).map((r) => boxed("log", "log", r, `${r.cells.time.html} ${r.cells.event.html}`)),
  ];
}

// --- every view ---------------------------------------------------------------------------------

export function viewOf(id: ViewId, st: HoloState): View {
  const name = (w?: number): Column => ({ id: "name", label: t("colName"), w });
  const host = (drop?: Column["drop"]): Column => ({ id: "host", label: t("colHost"), w: 12, drop });
  switch (id) {
    case "home": {
      const tip = nextJobText(st);
      return { columns: [{ id: "line", label: "" }], rows: homeRows(st), empty: "", note: tip ? `<span class="cx-ok">⛽ <b>${esc(tip.title)}</b></span> ${dim(tip.note)}` : undefined };
    }
    case "sessions":
      return {
        columns: [{ id: "state", label: t("colState"), w: 15 }, name(34), { id: "since", label: t("cxSince"), w: 13, named: true }, host(2), { id: "project", label: t("project"), w: 18, drop: 2 }, { id: "rc", label: "RC", w: 4 }, { id: "pr", label: "PR", w: 24, drop: 1 }, { id: "order", label: t("lastOrder"), drop: 1 }],
        rows: [...st.sessions].sort((a, b) => SESSION_ORDER[a.state] - SESSION_ORDER[b.state] || (b.stateSince ?? 0) - (a.stateSince ?? 0)).map(sessionRow),
        empty: t("noSessions"),
      };
    case "containers": {
      const down = downHosts(st);
      const stale = new Set(st.hosts.filter((x) => x.containersStale !== null).map((x) => x.id));
      const rank = (x: Container) => (stopped(x) && !down.has(x.host) ? 0 : fixUrgent(x) ? 1 : fixAction(x) ? 2 : x.update ? 3 : 4);
      return {
        columns: [name(26), host(), { id: "state", label: t("colState"), w: 14 }, { id: "update", label: t("update"), w: 20, drop: 2 }, { id: "cve", label: t("cxCve"), w: 11, named: true }, { id: "type", label: t("cxType"), w: 22, drop: 1 }, { id: "image", label: t("image"), drop: 1 }, { id: "stack", label: "Stack", w: 16, drop: 1, named: true }],
        rows: allContainers(st).sort((a, b) => rank(a) - rank(b) || a.host.localeCompare(b.host) || a.name.localeCompare(b.name)).map((x) => containerRow(x, down, stale.has(x.host))),
        note: st.hosts.filter((x) => staleText(x)).map((x) => tone("warn", `${x.id}: ${staleText(x)}`)).join(" · ") || undefined,
        empty: t("cxEmpty"),
      };
    }
    case "machines":
      return {
        columns: [name(14), { id: "state", label: t("colState"), w: 14, drop: 3 }, { id: "cpu", label: t("cpu"), w: 17, named: true }, { id: "ram", label: t("ram"), w: 17, named: true }, { id: "disk", label: t("disk"), w: 17, named: true }, { id: "trend", label: t("cxCpu24"), w: 16, drop: 1 }, { id: "containers", label: t("cxCont"), w: 8, drop: 3, named: true }, { id: "uptime", label: t("uptime"), w: 11, drop: 2, named: true }, { id: "notes", label: t("colNotes"), drop: 2 }, { id: "role", label: t("cxRole"), w: 28, drop: 1 }],
        rows: st.hosts.map((x) => hostRow(st, x)),
        empty: t("noHostsYet"),
      };
    case "alerts": {
      const list = [...st.hosts.flatMap((x) => x.alerts), ...st.strayAlerts].sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || Number(firing(b)) - Number(firing(a)));
      return {
        columns: [{ id: "level", label: t("cxLevel"), w: 13 }, name(34), host(), { id: "state", label: t("colState"), w: 11, drop: 2 }, { id: "since", label: t("cxSince"), w: 13, named: true }, { id: "summary", label: t("cxSummary"), drop: 2 }],
        rows: [...list.map(alertRow), ...st.snoozed.filter((s) => s.kind === "alert").map(putOffAlertRow)],
        empty: t("cxNoAlerts"),
      };
    }
    case "cves":
      return {
        columns: [name(26), host(), { id: "critical", label: t("cxCrit"), w: 9, named: true }, { id: "patched", label: t("cxPatched"), w: 11, named: true }, { id: "high", label: t("cxHigh"), w: 7, named: true }, { id: "kev", label: "KEV", w: 7, drop: 2 }, { id: "todo", label: t("cxTodo"), drop: 2 }, { id: "image", label: t("image"), w: 34, drop: 1 }],
        rows: allContainers(st)
          .filter(hasCves)
          .sort((a, b) => Number(fixUrgent(b)) - Number(fixUrgent(a)) || Number(fixAction(b) !== null) - Number(fixAction(a) !== null) || b.vulns!.fixableCritical - a.vulns!.fixableCritical || b.vulns!.critical - a.vulns!.critical || b.vulns!.high - a.vulns!.high)
          .map(cveRow),
        empty: t("cxNoCves"),
      };
    case "updates":
      return {
        columns: [name(26), host(), { id: "kind", label: t("cxKind"), w: 14 }, { id: "from", label: t("colFrom"), w: 20, drop: 2, named: true }, { id: "to", label: t("colTo"), w: 20, named: true }, { id: "notes", label: t("colNotes"), drop: 2 }, { id: "image", label: t("image"), w: 34, drop: 1 }],
        rows: [
          ...allContainers(st)
            .filter((x): x is Container & { update: NonNullable<Container["update"]> } => !!x.update)
            .sort((a, b) => (KIND_RANK[a.update.kind] ?? 3) - (KIND_RANK[b.update.kind] ?? 3) || a.host.localeCompare(b.host))
            .map(updateRow),
          ...st.snoozed.filter((s) => s.kind === "update").map(putOffUpdateRow),
        ],
        empty: t("cxNoUpdates"),
      };
    case "sites":
      return {
        columns: [name(), { id: "state", label: t("colState"), w: 17 }, { id: "http", label: "HTTP", w: 22, named: true }, { id: "ms", label: "ms", w: 9 }, host(2), { id: "checked", label: t("cxChecked"), w: 14, drop: 1, named: true }],
        rows: st.routes.map(siteRow).sort((a, b) => Number(a.cells.state.sort) - Number(b.cells.state.sort)),
        note: st.routes.some((r) => r.blocked) ? `${tone("warn", `⛔ ${t("blockade")}`)} ${dim(t("blockadeHint"))}` : undefined,
        empty: t("cxEmpty"),
      };
    case "lan": {
      const fresh = new Set(newLanDevices(st.lan, 7 * 86400_000).map((d) => d.mac));
      return {
        columns: [name(30), { id: "what", label: t("colWhat"), w: 26 }, { id: "ip", label: t("colIp"), w: 15 }, { id: "seen", label: t("colSeen"), w: 14, drop: 3, named: true }, { id: "presence", label: t("lanPresence"), w: 17, drop: 1, named: true }, { id: "model", label: t("lanModel"), w: 26, drop: 2 }, { id: "serves", label: t("lanServices"), drop: 1 }, { id: "kind", label: t("cxType"), hidden: true }, { id: "mac", label: "MAC", hidden: true }],
        rows: st.lan.map((d) => lanRow(d, fresh.has(d.mac))),
        note: st.lan.length ? dim(`${st.lan.filter((d) => d.online).length} ${t("lanSummary")}${st.sources.lan.at ? ` · ${t("lanScanned").toLowerCase()} ${ago(st.sources.lan.at)}` : ""}`) : undefined,
        empty: t(st.sources.lan.off ? "lanOff" : "lanNoDevices"),
      };
    }
    case "log":
      return {
        columns: [{ id: "time", label: t("colTime"), w: 13 }, { id: "event", label: t("cxEvent") }, { id: "type", label: t("cxType"), w: 16, drop: 2 }, host(1)],
        rows: logRows(st),
        empty: t("quiet"),
      };
    case "health":
      return {
        columns: [{ id: "state", label: "", w: 2 }, { id: "name", label: t("colName"), w: 38 }, { id: "kind", label: t("colWhat"), w: 24, drop: 2 }, host(2), { id: "detail", label: t("colState") }],
        rows: st.health.map((i) => {
          const cls: Tone = i.level === "bad" ? "bad" : i.level === "warn" ? "warn" : "";
          return {
            key: `health:${i.id}`,
            pick: i.host ? `h:${i.host}` : undefined,
            tone: cls,
            cells: { state: { html: `<span class="cx-${cls || "ok"}">●</span>`, text: i.level, sort: i.level === "bad" ? 0 : i.level === "warn" ? 1 : 2, num: null }, name: h(`<b>${esc(i.subject)}</b>`), kind: c(healthKind(i)), host: c(i.host), detail: h(tone(cls, healthText(i))) },
          };
        }),
        empty: t("cxEmpty"),
      };
    case "pulls":
      return {
        columns: [{ id: "name", label: t("cxTitle") }, { id: "repo", label: "Repo", w: 24 }, { id: "number", label: "#", w: 6 }, { id: "state", label: t("colState"), w: 38, drop: 2 }, { id: "author", label: t("cxAuthor"), w: 20, named: true }, { id: "updated", label: t("cxUpdated"), w: 13, drop: 2, named: true }],
        rows: st.pulls.map((p) => ({
          key: `pr:${p.url}`,
          tone: p.checks === "fail" || p.conflict ? "bad" : isReady(p) ? "warn" : p.draft ? "off" : "",
          cells: { name: h(`<b>${esc(p.title)}</b>`), repo: c(p.repo.split("/")[1] ?? p.repo), number: c(String(p.number), p.number), state: h(pullNotes(p).join(" · ")), author: h(pullAuthor(p)), updated: when(p.updatedAt) },
          url: p.url,
          copy: p.url,
          acts: mergeButton(p, st),
          more: `${p.repo} #${p.number}`,
        })),
        empty: t("cxNoPulls"),
      };
    case "worktrees": {
      const spare = spareMb(st.worktrees);
      return {
        columns: [name(38), { id: "repo", label: "Repo", w: 18, drop: 2 }, { id: "size", label: t("cxSize"), w: 9 }, { id: "state", label: t("colState") }, { id: "branch", label: t("cxBranch"), w: 26, drop: 1, named: true }, { id: "path", label: t("cxPath"), hidden: true, named: true }],
        rows: st.worktrees.map((w) => ({
          key: `wt:${w.path}`,
          pick: w.session ? `s:${w.session}` : undefined,
          tone: w.spare ? "warn" : "",
          cells: { name: h(`<b>${esc(worktreeName(w))}</b>`), repo: c(w.repo), size: c(size(w.mb), w.mb), state: h([w.spare ? tone("warn", t("cxSpare")) : "", ...worktreeNotes(w)].filter(Boolean).join(" · ")), branch: c(w.branch ?? t("wtNoBranch")), path: c(w.path) },
          url: w.pr?.url,
          copy: w.path,
        })),
        note: spare ? dim(`${t("wtSpare")}: ${size(spare)}`) : undefined,
        empty: t("cxEmpty"),
      };
    }
    case "quotas": {
      const tip = nextJobText(st);
      return {
        columns: [name(28), { id: "window", label: t("cxWindow"), w: 9 }, { id: "used", label: t("quotaTitle"), w: 26 }, { id: "resets", label: t("cxResets"), w: 14, drop: 3, named: true }, { id: "notes", label: t("colNotes"), drop: 2 }, { id: "read", label: t("cxAnswered"), hidden: true, named: true }],
        rows: quotaRows(st),
        note: tip ? `<span class="cx-ok">⛽ <b>${esc(tip.title)}</b></span> ${dim(tip.note)}` : undefined,
        empty: t("cxEmpty"),
      };
    }
    case "sources":
      return {
        columns: [name(24), { id: "state", label: t("colState"), w: 16 }, { id: "seen", label: t("cxAnswered"), w: 18, drop: 2, named: true }, { id: "error", label: t("colNotes") }],
        rows: (Object.keys(st.sources) as (keyof HoloState["sources"])[]).map((k) => {
          const s = st.sources[k];
          const bad = sourceStale(st, k);
          return {
            key: `src:${k}`,
            tone: s.off ? "off" : bad ? "warn" : "",
            cells: {
              name: h(`<b>${esc(sourceName(k))}</b>`),
              state: h(s.off ? dim(`○ ${t("cxOff")}`) : bad ? tone("warn", `■ ${t("stale")}`) : unasked(st, k) ? dim("…") : `<span class="cx-ok">●</span> ${esc(t("cxAnswering"))}`),
              seen: when(s.at),
              error: c(s.off ? "" : [bad ? sourceNote(k) : "", s.error && !unasked(st, k) ? s.error : ""].filter(Boolean).join(" · ")),
            },
            more: k,
          };
        }),
        empty: "",
      };
  }
}

/** How many things want attention in each view, and how badly: the figures of the menu. */
export function badges(st: HoloState): Record<ViewId, { n: number; tone: Tone }> {
  const badge = (id: ViewId, bad: number, warn: number, other: Tone = "warn") => [id, bad ? { n: bad, tone: "bad" as Tone } : { n: warn, tone: warn ? other : ("" as Tone) }] as const;
  const down = downHosts(st);
  const all = allContainers(st);
  const alerts = [...st.hosts.flatMap((x) => x.alerts), ...st.strayAlerts].filter(firing);
  return Object.fromEntries([
    badge("home", 0, 0),
    badge("sessions", 0, st.sessions.filter((s) => s.state === "waiting").length, "gold"),
    badge("containers", 0, all.filter((x) => stopped(x) && !down.has(x.host)).length),
    badge("machines", down.size, fillingUp(st).length),
    badge("alerts", alerts.filter((a) => a.level === "critical").length, alerts.filter((a) => a.level === "warning").length),
    badge("cves", all.filter(fixUrgent).length, all.filter((x) => fixAction(x) && !fixUrgent(x)).length),
    badge("updates", 0, all.filter((x) => x.update).length, "upd"),
    badge("sites", st.routes.filter((r) => r.ok === false && !r.blocked).length, st.routes.filter((r) => r.blocked).length),
    badge("lan", 0, newLanDevices(st.lan).length),
    badge("log", 0, 0),
    badge("health", st.health.filter((i) => i.level === "bad").length, st.health.filter((i) => i.level === "warn").length),
    badge("pulls", 0, waitingPulls(st).length),
    badge("worktrees", 0, st.worktrees.filter((w) => w.spare).length),
    badge("quotas", 0, lowQuotaTexts(st).length),
    badge("sources", 0, failingSources(st).length),
  ]) as Record<ViewId, { n: number; tone: Tone }>;
}

const LOUDEST: Tone[] = ["bad", "gold", "warn", "upd"];

/** The figure of an entry of the menu: all its lists together, as loud as the loudest. */
export function tabBadge(all: Record<ViewId, { n: number; tone: Tone }>, tab: TabId): { n: number; tone: Tone } {
  const mine = listsOf(tab).map((v) => all[v]);
  return { n: mine.reduce((n, b) => n + b.n, 0), tone: LOUDEST.find((x) => mine.some((b) => b.n && b.tone === x)) ?? "" };
}

/** The view that has the row of a pick, and that row. */
export function placeOf(pick: string): { view: ViewId; key: string } | null {
  switch (pick[0]) {
    case "s": return { view: "sessions", key: pick };
    case "c": return { view: "containers", key: pick };
    case "h": return { view: "machines", key: pick };
    case "r": return { view: "sites", key: pick };
    case "l": return { view: "lan", key: pick };
    case "a": return { view: "alerts", key: "" };
    case "g": return { view: "sites", key: "" };
    case "q": return { view: "quotas", key: "" };
    case "v": {
      const to = parseView(pick);
      return to && { view: to.id, key: to.key ?? "" };
    }
  }
  return null;
}
