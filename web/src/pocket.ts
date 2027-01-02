// The phone view: what needs you and a row per machine, sessions, alerts and
// the map, in four tabs. Anything tapped opens as a full-screen page (the
// panel's own cards and lists, see Panel.showPage).

import { waitingPulls } from "../../shared/pulls.ts";
import { fixAction, fixUrgent, fixWaiting, hasCves } from "../../shared/fix.ts";
import type { Alert, HoloState, HostState, Session } from "../../shared/types.ts";
import type { Digest } from "../../shared/digest.ts";
import { esc } from "./editor.ts";
import { fillingUp, healthKind, healthText, staleText, tunnelText } from "./health.ts";
import { ago, count, fixCount, fixText, t, tHostRole, tSessionState, updateKind } from "./i18n.ts";
import { hostIssues } from "./issues.ts";
import { viewPage, viewTitle } from "./consoleviews.ts";
import { gaugeLevel, memNormal } from "./levels.ts";
import { lowQuotaTexts, nextJobText, quotasHtml } from "./quotas.ts";
import { mergeButton } from "./mergeview.ts";
import { pullAuthor, pullLink, pullNotes, pullsHtml, size, spareMb, worktreesChip, worktreesHtml } from "./repos.ts";
import { newLanDevices } from "./landevices.ts";
import type { Nav } from "./nav.ts";
import type { Panel } from "./panel.ts";
import { portraitUrl, spriteUrl } from "./portraits.ts";
import { statusKey } from "./scene.ts";
import { snoozedHtml } from "./snoozeview.ts";
import { failingSources, sourceName, sourcesOn } from "./sources.ts";
import { fill } from "./fill.ts";
import { updatesTask } from "./tasks.ts";
import { barsPath, trendOf } from "./trends.ts";

export type PocketTab = "home" | "sessions" | "alerts" | "map";
const TABS: PocketTab[] = ["home", "sessions", "alerts", "map"];
const ICON: Record<PocketTab, string> = {
  home: "M2 8h2V6h2V4h2V2h2v2h2v2h2v2h2v2h-2v6h-4v-4H8v4H4v-6H2z",
  sessions: "M5 2h8v2h2v5h-2v2H5V9H3V4h2zM6 5v3h6V5zM3 12h12v2h1v2H2v-2h1z",
  alerts: "M8 1h2v3h2v3h1v3h2v3h1v3H2v-3h1v-3h2V7h1V4h2zM8 6v5h2V6zM8 12v2h2v-2z",
  map: "M6 1h6v2h2v2h2v6h-2v2h-2v2H6v-2H4v-2H2V5h2V3h2zM7 6v4h4V6z",
};

const SESSION_ORDER = { waiting: 0, busy: 1, idle: 2, offline: 3, ended: 4 } as const;
const firing = (a: Alert) => a.state === "Alerting";
const byState = (a: Session, b: Session) => SESSION_ORDER[a.state] - SESSION_ORDER[b.state] || (b.stateSince ?? 0) - (a.stateSince ?? 0);
const shortUrl = (u: string) => u.replace(/^https?:\/\//, "");

export class PocketView {
  tab: PocketTab = "home";
  private el: HTMLElement;
  private bar: HTMLElement;
  private state: HoloState | null = null;
  private shown = false;
  private scrolls: Partial<Record<PocketTab, number>> = {};
  private panel: Panel;
  private onTab: () => void;

  constructor(root: HTMLElement, panel: Panel, nav: Nav, onTab: () => void) {
    this.panel = panel;
    this.onTab = onTab;
    root.insertAdjacentHTML("beforeend", `<main class="pocket"></main><nav class="pk-nav"></nav>`);
    this.el = root.querySelector<HTMLElement>(".pocket")!;
    this.bar = root.querySelector<HTMLElement>(".pk-nav")!;
    this.bar.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-pk]");
      if (!b) return;
      const again = this.tab === b.dataset.pk && !nav.page;
      nav.home();
      if (again) this.el.scrollTo({ top: 0, behavior: "smooth" });
      else this.go(b.dataset.pk as PocketTab);
    });
    this.el.addEventListener("click", (e) => {
      const go = (e.target as HTMLElement).closest<HTMLElement>("[data-page]");
      if (go) nav.open(go.dataset.page!);
    });
    this.el.addEventListener("keydown", (e) => {
      const go = (e.target as HTMLElement).closest<HTMLElement>("[data-page]");
      if (go && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        nav.open(go.dataset.page!);
      }
    });
  }

  show(on: boolean): void {
    this.shown = on;
    this.render();
  }

  setState(state: HoloState): void {
    this.state = state;
    this.render();
  }

  private go(tab: PocketTab): void {
    if (tab === this.tab) return;
    this.scrolls[this.tab] = this.el.scrollTop;
    this.tab = tab;
    this.render();
    this.el.scrollTop = this.scrolls[tab] ?? 0;
    this.onTab();
  }

  render(): void {
    if (!this.shown) return;
    const st = this.state;
    this.renderBar(st);
    const html = !st ? `<p class="empty">${esc(t("reconnecting"))}</p>` : this.tab === "home" ? this.home(st) : this.tab === "sessions" ? this.sessions(st) : this.tab === "alerts" ? this.alerts(st) : "";
    // untouched when nothing changed: a tap never lands on a row being replaced
    fill(this.el, html);
  }

  private renderBar(st: HoloState | null): void {
    const u = st ? urgent(st) : null;
    const badge: Partial<Record<PocketTab, [number, string]>> = u
      ? {
          sessions: [u.waiting.length, "gold"],
          alerts: [pressing(u) + u.fixLater.length, u.down.length + u.sites.length + u.critical.length + u.tunnels.length + u.fixable.length ? "bad" : "warn"],
        }
      : {};
    const name: Record<PocketTab, string> = { home: t("pkHome"), sessions: t("sessions"), alerts: t("pkAlerts"), map: t("viewMap") };
    const html = TABS.map((id) => {
      const [n, tone] = badge[id] ?? [0, ""];
      return `<button data-pk="${id}" class="${id === this.tab ? "on" : ""}" ${id === this.tab ? 'aria-current="page"' : ""}><svg viewBox="0 0 18 18" aria-hidden="true" shape-rendering="crispEdges"><path fill-rule="evenodd" d="${ICON[id]}"/></svg><span>${esc(name[id])}</span>${n ? `<b class="${tone}">${n}</b>` : ""}</button>`;
    }).join("");
    fill(this.bar, html);
  }

  // --- home ---------------------------------------------------------------------

  private home(st: HoloState): string {
    const u = urgent(st);
    const cards = [
      ...u.waiting.map((s) => this.sessionCard(s, st)),
      ...u.down.map((h) => card("bad", `h:${h.id}`, `${h.id} · ${t("down")}`, tHostRole(h.id))),
      ...u.sites.map((r) => card("bad", `r:${r.url}`, `${shortUrl(r.url)} · ${t("routeDown")}`, r.error ?? String(r.status ?? ""))),
      ...u.critical.map((a) => alertCard("bad", a)),
      ...u.tunnels.map((h) => card("bad", `h:${h.id}`, `${t("tunnel")} ${h.id} ×0`, "")),
      ...u.warnings.map((a) => alertCard("warn", a)),
      ...u.quiet.map((h) => card("warn", `h:${h.id}`, h.id, tunnelText(h)!)),
      ...u.silent.map((h) => card("warn", `h:${h.id}`, h.id, staleText(h)!)),
      ...u.stopped.map((c) => card("warn", `c:${c.host}/${c.name}`, `${c.name} · ${t(statusKey(c.status))}`, c.host)),
      ...(u.fixable.length ? [leads("bad", "list:threats", `${u.fixable.length} ${t("fixableCves")}`, u.fixable.map((c) => c.name).join(", "))] : []),
      ...u.ailing.map((i) => card(i.level === "bad" ? "bad" : "warn", i.host ? `h:${i.host}` : null, `${healthKind(i)}: ${i.subject}`, healthText(i))),
      ...u.filling.map((f) => card("warn", `h:${f.host}`, `${f.host}: ${t("diskSoon").replace("{d}", String(f.days))}`, f.mount)),
      ...(st.routes.some((r) => r.blocked) ? [card("warn", "g", t("sitesBlocked"), t("blockadeHint"))] : []),
      ...waitingPulls(st).map((p) => `<article class="pk-card warn"><strong>${pullLink(p, `${p.repo.split("/")[1]} #${p.number}`)}</strong><p>${esc(p.title)} · ${pullAuthor(p)} · ${pullNotes(p).join(" · ")}</p>${mergeButton(p, st)}</article>`),
      ...lowQuotaTexts(st).map((q) => card("warn", "q", q.title, q.note)),
      ...u.fresh.map((d) => card("warn", `l:${d.mac}`, t("lanNewChip").replace(/^./, (c) => c.toUpperCase()), `${d.names[0] ?? d.brand ?? ""} ${d.ip}`.trim())),
      ...(worktreesChip(st) ? [leads("warn", viewPage("worktrees"), `${size(spareMb(st.worktrees))} ${t("wtChip")}`, t("wtSpare"))] : []),
      ...u.failing.map((k) => leads("warn", viewPage("sources", `src:${k}`), `${sourceName(k)}: ${t("stale")}`, st.sources[k].error ?? "")),
    ];
    const digest = this.panel.digestData;
    const tip = nextJobText(st);
    const machines = st.hosts.map((h) => {
      const place = st.settings.hosts.find((x) => x.id === h.id)?.place ?? null;
      const issues = hostIssues(h, st);
      const known = h.up !== null || h.cpu !== null;
      const near = st.lan.some((d) => d.online && d.host === h.id);
      const text = issues.length
        ? `<span class="pk-${issues[0].tone}">${esc(issues[0].text)}</span>${issues.length > 1 ? ` <span class="dim">+${issues.length - 1}</span>` : ""}`
        : known ? `<span class="pk-ok">✓ ${esc(t("up"))}</span>` : `<span class="dim">${esc(near ? t("onLan") : t("unknown"))}</span>`;
      const cpu = trendOf(h.id)?.cpu;
      return `<li class="pk-host" data-pick="h:${esc(h.id)}" tabindex="0" role="button">
        <img src="${portraitUrl(place)}" alt="" class="${h.up === false || !(known || near) ? "off" : ""}">
        <div class="grow"><strong>${esc(h.id)}</strong><small>${text}</small>${figures(h, st)}</div>
        ${cpu?.some((v) => v !== null) ? `<svg class="pk-cpu" viewBox="0 0 ${cpu.length} 24" preserveAspectRatio="none" shape-rendering="crispEdges" role="img" aria-label="${esc(t("cpu"))} 24 h"><path d="${barsPath(cpu)}"/></svg>` : ""}
        <i class="pk-go" aria-hidden="true">›</i></li>`;
    });
    const all = st.hosts.flatMap((h) => h.containers);
    const stopped = u.stopped.length;
    const cves = all.filter(hasCves).length;
    const on = sourcesOn(st);
    const up = st.routes.filter((r) => r.ok).length;
    const more = (page: string, title: string, sub: string) => `<li class="pk-more" data-page="${page}" tabindex="0" role="button"><strong>${esc(title)}</strong><small>${esc(sub)}</small><i class="pk-go" aria-hidden="true">›</i></li>`;
    return `${cards.length ? `<div class="pk-cards">${cards.join("")}</div>` : `<p class="pk-calm">✓ ${esc(t("nothingPending"))}</p>`}
      ${tip ? `<article class="pk-card tip" data-pick="q" tabindex="0" role="button"><strong>⛽ ${esc(tip.title)}</strong><p>${esc(tip.note)}</p></article>` : ""}
      ${digest && !this.panel.digestSeen ? digestCard(digest) : ""}
      <h3>${esc(t("textMachines"))}</h3>
      ${machines.length ? `<ul class="pk-list">${machines.join("")}</ul>` : `<p class="empty">${esc(t("noHostsYet"))}</p>`}
      ${quotasHtml(st)}
      <h3>${esc(t("pkMore"))}</h3>
      <ul class="pk-list">
        ${all.length ? more(viewPage("containers"), t("containers"), `${all.length}${stopped ? ` · ${stopped} ${t(stopped === 1 ? statusKey("exited") : "stoppedShort")}` : ""}`) : ""}
        ${all.length ? more(viewPage("cves"), viewTitle("cves"), count(cves, "pkImage", "pkImages")) : ""}
        ${st.routes.length ? more("list:routes", t("textSites"), `${up}/${st.routes.length} ${t("routeUp")}`) : ""}
        ${more("list:lan", t("textLan"), `${st.lan.filter((d) => d.online).length} ${t("lanSummary")}`)}
        ${more("list:log", t("textLog"), st.events[0] ? ago(st.events[0].at) : "")}
        ${on.length ? more(viewPage("sources"), viewTitle("sources"), `${on.length - u.failing.length}/${on.length} ${t("pkAnswer")}`) : ""}
      </ul>`;
  }

  // --- sessions -----------------------------------------------------------------

  private sessions(st: HoloState): string {
    if (!st.sessions.length) return `<p class="empty">${esc(t("noSessions"))}</p>${pullsHtml(st)}${worktreesHtml(st)}`;
    return `<div class="pk-cards">${[...st.sessions].sort(byState).map((s) => this.sessionCard(s, st)).join("")}</div>${pullsHtml(st)}${worktreesHtml(st)}`;
  }

  private sessionCard(s: Session, st: HoloState): string {
    const resume = `claude --resume ${s.id}`;
    const over = s.state === "ended" || s.state === "offline";
    const order = s.state === "waiting" ? s.message : s.lastPrompt;
    const pr = this.panel.prHtml(s);
    const action = over
      ? ""
      : s.rc
        ? `<a class="btn primary" href="${esc(s.rcUrl ?? "https://claude.ai/code")}" target="_blank" rel="noreferrer">${esc(t("lanOpen"))}</a>`
        : `<button class="btn" data-copy="${esc(resume)}" data-label="${esc(t("pkCopyCmd"))}">${esc(t("pkCopyCmd"))}</button>`;
    return `<article class="pk-card pk-ses ${s.state}">
      <div class="pk-tap" data-pick="s:${esc(s.key)}" tabindex="0" role="button">
        <img src="${spriteUrl(s.state === "idle" || over ? "pilotStand" : "rebelA")}" alt="">
        <div class="grow"><strong>${esc(s.name)}</strong>
          <small><i class="state ${s.state}"></i> <b>${esc(tSessionState(s.state))}</b> ${esc(ago(s.stateSince))} · ${esc(s.project)}${s.host === st.settings.localHost ? "" : ` · ${esc(s.host)}`}</small></div>
      </div>
      ${order || pr || action ? `<div class="pk-foot"><div class="grow">
        ${order ? `<p class="${s.state === "waiting" ? "pk-ask" : "pk-order"}">${s.state === "waiting" ? "" : "› "}${esc(order)}</p>` : ""}
        ${pr ? `<small>PR ${pr}</small>` : ""}${s.rc === false && !over ? `<small>${esc(t("pkNoRc"))}</small>` : ""}</div>${action}</div>` : ""}
    </article>`;
  }

  // --- alerts -------------------------------------------------------------------

  private alerts(st: HoloState): string {
    const p = this.panel;
    const u = urgent(st);
    const all = st.hosts.flatMap((h) => h.containers);
    const fixable = [...u.fixable].sort((a, b) => b.vulns!.fixableCritical - a.vulns!.fixableCritical);
    const unfixable = all.filter((c) => c.vulns?.critical && !fixAction(c)).length;
    const updates = all.filter((c) => c.update);
    const pending = st.hosts.flatMap((h) => h.alerts).filter((a) => !firing(a) || a.level === "info");
    const section = (title: string, tone: string, rows: string[]) => (rows.length ? `<h3 class="${tone}">${esc(title)} · ${rows.length}</h3><ul class="list">${rows.join("")}</ul>` : "");
    const row = (pick: string, dot: string, title: string, sub: string) => `<li class="row" data-pick="${esc(pick)}" tabindex="0" role="button"><i class="state ${dot}"></i><div class="grow"><strong>${esc(title)}</strong><small>${esc(sub)}</small></div></li>`;
    const calm = !pressing(u) && !u.fixLater.length;
    return `${p.digestData ? digestCard(p.digestData) : ""}
      ${calm ? `<p class="pk-calm">✓ ${esc(t("allClear"))}</p>` : ""}
      ${section(t("dgOutages"), "bad-text", [...u.down.map((h) => row(`h:${h.id}`, "crit", h.id, t("down"))), ...u.sites.map((r) => row(`r:${r.url}`, "crit", shortUrl(r.url), t("routeDown"))), ...u.tunnels.map((h) => row(`h:${h.id}`, "crit", h.id, `${t("tunnel")} ×0`))])}
      ${section(t("stale"), "warn-text", [...u.quiet.map((h) => row(`h:${h.id}`, "high", h.id, tunnelText(h)!)), ...u.silent.map((h) => row(`h:${h.id}`, "high", h.id, staleText(h)!)), ...u.failing.map((k) => `<li class="row" data-page="${esc(viewPage("sources", `src:${k}`))}" tabindex="0" role="button"><i class="state high"></i><div class="grow"><strong>${esc(sourceName(k))}</strong><small>${esc(st.sources[k].error ?? "")}</small></div></li>`)])}
      ${section(t("critAlertsTitle"), "bad-text", u.critical.filter((a) => a.host).map((a) => p.alertRow(a)))}
      ${section(t("warnAlertsTitle"), "warn-text", u.warnings.filter((a) => a.host).map((a) => p.alertRow(a)))}
      ${section(t("infoAlertsTitle"), "", pending.map((a) => p.alertRow(a)))}
      ${p.strayHtml(st)}
      ${section(t("stopped"), "warn-text", u.stopped.map((c) => row(`c:${c.host}/${c.name}`, "high", c.name, `${c.host} · ${t(statusKey(c.status))}`)))}
      ${section(t("disk"), "warn-text", u.filling.map((f) => row(`h:${f.host}`, "high", f.host, `${t("diskSoon").replace("{d}", String(f.days))} · ${f.mount}`)))}
      ${snoozedHtml(st.snoozed)}
      ${p.healthHtml(st.health)}
      ${section(t("textVulns"), "bad-text", fixable.map((c) => row(`c:${c.host}/${c.name}`, "crit", c.name, `${c.host} · ${fixCount([c])} · ${fixText(c)}`)))}
      ${section(t("fixWaitTitle"), "warn-text", u.fixLater.map((c) => row(`c:${c.host}/${c.name}`, "high", c.name, `${c.host} · ${fixCount([c])} · ${fixText(c)}`)))}
      ${unfixable ? `<p class="pk-rest" data-page="${viewPage("cves")}" tabindex="0" role="button">${esc(t("pkUnfixable").replace("{n}", String(unfixable)))} ›</p>` : ""}
      ${updates.length ? `<h3 class="upd">▲ ${esc(t("updates"))} · ${updates.length}</h3>${p.taskButton(updatesTask(updates), { kind: "updates" })}<ul class="list">${updates.map((c) => row(`c:${c.host}/${c.name}`, "upd", c.name, `${c.host} · ${c.tag} → ${c.update!.tag} · ${updateKind(c.update!.kind)}`)).join("")}</ul>` : ""}`;
  }
}

/** Everything worth stopping for, apart from updates, which can wait. */
function urgent(st: HoloState) {
  const down = st.hosts.filter((h) => h.up === false);
  const gone = new Set(down.map((h) => h.id));
  const alerts = [...st.hosts.flatMap((h) => h.alerts), ...st.strayAlerts].filter(firing);
  return {
    waiting: st.sessions.filter((s) => s.state === "waiting"),
    down,
    quiet: st.hosts.filter((h) => h.tunnelStale !== null),
    failing: failingSources(st),
    fixable: st.hosts.flatMap((h) => h.containers).filter(fixUrgent),
    fixLater: st.hosts.flatMap((h) => h.containers).filter(fixWaiting),
    tunnels: st.hosts.filter((h) => h.tunnelConnections === 0),
    silent: st.hosts.filter((h) => h.up !== false && h.containersStale !== null),
    sites: st.routes.filter((r) => r.ok === false && !r.blocked),
    critical: alerts.filter((a) => a.level === "critical"),
    warnings: alerts.filter((a) => a.level === "warning"),
    stopped: st.hosts.flatMap((h) => h.containers).filter((c) => c.status !== "running" && !gone.has(c.host)),
    ailing: st.health.filter((i) => i.level !== "ok"),
    filling: fillingUp(st),
    fresh: newLanDevices(st.lan),
  };
}

/** How many things the alerts tab is about: none, and it says all is clear. */
const pressing = (u: ReturnType<typeof urgent>) =>
  [u.down, u.sites, u.critical, u.warnings, u.stopped, u.ailing, u.filling, u.tunnels, u.quiet, u.silent, u.failing, u.fixable].reduce((n, l) => n + l.length, 0);

const card = (tone: string, pick: string | null, title: string, sub: string) =>
  `<article class="pk-card ${tone}"${pick ? ` data-pick="${esc(pick)}" tabindex="0" role="button"` : ""}><strong>${esc(title)}</strong>${sub ? `<p>${esc(sub)}</p>` : ""}</article>`;
/** One that leads to a list instead of a card. */
const leads = (tone: string, page: string, title: string, sub: string) =>
  `<article class="pk-card ${tone}" data-page="${esc(page)}" tabindex="0" role="button"><strong>${esc(title)}</strong>${sub ? `<p>${esc(sub)}</p>` : ""}</article>`;

/** "CPU 12% · RAM 40% · disk 61%", lit up where it is too much. */
function figures(h: HostState, st: HoloState): string {
  const said = ([[t("cpu"), h.cpu, null], [t("ram"), h.mem, memNormal(st, h.id)], [t("disk"), h.disk, null]] as const)
    .filter(([, v]) => v !== null)
    .map(([label, v, normal]) => `<span class="${({ "": "", warn: "pk-warn", crit: "pk-bad" } as const)[gaugeLevel(v, normal)]}">${esc(label)} ${Math.round(v! * 100)}%</span>`);
  return said.length ? `<span class="pk-figs">${said.join("")}</span>` : "";
}
const alertCard = (tone: string, a: Alert) => card(tone, `a:${a.host ?? ""}`, `${a.name}${a.host ? ` · ${a.host}` : ""}`, a.summary);

function digestCard(d: Digest): string {
  const parts = [
    d.outages.length ? `${d.outages.length} ${t("dgOutages").toLowerCase()}` : "",
    d.alerts.length ? `${d.alerts.length} ${t("alerts").toLowerCase()}` : "",
    d.done.length ? count(d.done.length, "pkDone", "pkDoneN") : "",
    d.deployed.length ? count(d.deployed.length, "pkDeploy", "pkDeployN") : "",
    d.lan.length ? count(d.lan.length, "lanNewChip", "lanNewChipN") : "",
  ].filter(Boolean);
  return `<article class="pk-card since" data-page="digest" tabindex="0" role="button"><strong>↺ ${esc(t("sinceVisit"))} <small>${esc(ago(d.from))}</small></strong><p>${esc(parts.join(" · "))}</p></article>`;
}
