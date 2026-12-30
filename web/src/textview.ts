// Text mode: the same state as a plain, readable page. No metaphors and no
// map: first what needs doing, then each area as a short table.

import { waitingPulls } from "../../shared/pulls.ts";
import { fixUrgent } from "../../shared/fix.ts";
import type { Alert, Container, HoloEvent, HoloState, LanDevice, Session } from "../../shared/types.ts";
import { ago, duration, getLang, fixText, severityText, t, tEvent, tHostRole, tLevel, tSessionState, tWhat, updateKind } from "./i18n.ts";
import { fillingUp, healthKind, healthText, staleText, tunnelText } from "./health.ts";
import { failingSources, sourceName } from "./sources.ts";
import { gaugeLevel, memNormal } from "./levels.ts";
import { trendOf } from "./trends.ts";
import { fill } from "./fill.ts";
import { lanName, lanRealName, lanTitles, newLanDevices } from "./landevices.ts";
import { esc, type ListSection, type Tab } from "./panel.ts";
import { quotaLevel } from "../../shared/quotas.ts";
import { lowQuotaTexts, nextJobText, quotaError, quotaUsed, quotaName, quotaPaceText, quotaReset, quotaWindow } from "./quotas.ts";
import { pullLink, pullNotes, size, spareMb, worktreeName, worktreeNotes } from "./repos.ts";
import { snoozeAlert, snoozedHtml } from "./snoozeview.ts";
import { pickKey, statusKey } from "./scene.ts";

type Section = "now" | "sessions" | "quotas" | "pulls" | "machines" | "sites" | "updates" | "vulns" | "health" | "worktrees" | "lan" | "log";

const SECTIONS: Section[] = ["now", "sessions", "quotas", "pulls", "machines", "sites", "updates", "vulns", "health", "worktrees", "lan", "log"];
const SESSION_ORDER = { waiting: 0, busy: 1, idle: 2, offline: 3, ended: 4 } as const;
const LEVEL_ORDER = { critical: 0, warning: 1, info: 2 } as const;
/** Where a chip of the priority strip leads in text mode. */
const FROM_TAB: Record<Tab, Section> = { fleet: "now", systems: "machines", threats: "now", routes: "sites", lan: "lan", log: "log" };
const KIND_RANK: Record<string, number> = { major: 0, minor: 1, patch: 2 };

const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
const level = (v: number | null, normal: number | null = null) => ({ "": "", warn: "warn", crit: "bad" })[gaugeLevel(v, normal)];
const host = (url: string) => url.replace(/^https?:\/\//, "");
const firing = (a: Alert) => a.state === "Alerting";

export class TextView {
  private el: HTMLElement;
  private state: HoloState | null = null;

  constructor(root: HTMLElement) {
    root.insertAdjacentHTML("beforeend", `<main class="textview" hidden></main>`);
    this.el = root.querySelector<HTMLElement>(".textview")!;
    this.el.addEventListener("click", (e) => {
      const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[data-sec]");
      if (!a) return;
      e.preventDefault();
      this.scrollTo(a.dataset.sec as Section);
    });
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  show(on: boolean): void {
    this.el.hidden = !on;
    if (on) this.render();
  }

  setState(state: HoloState): void {
    this.state = state;
    if (!this.visible) return;
    // do not pull the text from under a selection being copied
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed && this.el.contains(sel.anchorNode)) return;
    this.render();
  }

  go(tab: Tab, section: ListSection | null): void {
    this.scrollTo(section ?? FROM_TAB[tab]);
  }

  private scrollTo(section: Section): void {
    this.el.querySelector(`#tv-${section}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  render(): void {
    if (!this.visible) return;
    const st = this.state;
    if (!st) {
      fill(this.el, `<p class="tv-empty">${esc(t("reconnecting"))}</p>`);
      return;
    }
    const titles: Record<Section, string> = {
      now: t("now"),
      sessions: t("textSessions"),
      quotas: t("quotaTitle"),
      pulls: t("pullsTitle"),
      worktrees: t("wtTitle"),
      machines: t("textMachines"),
      sites: t("textSites"),
      updates: t("textUpdates"),
      vulns: t("textVulns"),
      health: t("hTitle"),
      lan: t("textLan"),
      log: t("textLog"),
    };
    const bodies: Record<Section, string> = {
      now: this.now(st),
      sessions: this.sessions(st),
      quotas: this.quotas(st),
      pulls: this.pulls(st),
      worktrees: this.worktrees(st),
      machines: this.machines(st),
      sites: this.sites(st),
      updates: this.updates(st),
      vulns: this.vulns(st),
      health: this.health(st),
      lan: this.lan(st),
      log: this.log(st),
    };
    const shown = SECTIONS.filter((s) => bodies[s]);
    fill(this.el, `<div class="tv-page">
      <nav class="tv-toc">${shown.map((s) => `<a href="#tv-${s}" data-sec="${s}">${esc(titles[s])}</a>`).join("")}</nav>
      ${shown.map((s) => `<section id="tv-${s}" class="tv-sec tv-${s}"><h2>${esc(titles[s])}</h2>${bodies[s]}</section>`).join("")}
    </div>`);
  }

  // --- what needs doing -------------------------------------------------------------------

  private now(st: HoloState): string {
    const items: string[] = [];
    const item = (tone: string, html: string) => items.push(`<li class="tv-${tone}">${html}</li>`);
    const since = (kind: HoloEvent["kind"], subject: string) => st.events.find((e) => e.kind === kind && e.subject === subject)?.at ?? null;

    for (const s of st.sessions.filter((x) => x.state === "waiting")) {
      const resume = `claude --resume ${s.id}`;
      item(
        "gold",
        `<b>«${esc(s.name)}»</b> ${esc(t("waitingMsg"))} <span class="tv-dim">${esc(ago(s.stateSince))} · ${esc(s.project)} · ${esc(s.host)}</span>
        ${s.message ? `<div class="tv-quote">${esc(s.message)}</div>` : ""}
        <div class="tv-cmd">${esc(t("resumeWith"))} <code>${s.host !== st.settings.localHost ? `${esc(s.host)}$ ` : ""}${esc(resume)}</code> <button class="btn" data-copy="${esc(resume)}">${esc(t("copy"))}</button>${s.rc ? ` <a href="${esc(s.rcUrl ?? "https://claude.ai/code")}" target="_blank" rel="noreferrer">${esc(t("openRc"))} ↗</a>` : ""}</div>`,
      );
    }
    for (const h of st.hosts.filter((x) => x.up === false)) {
      const at = since("host_down", h.id);
      item("bad", `<b>${esc(h.id)}</b> ${esc(t("hostDownFor"))}${at ? ` ${esc(ago(at))}` : ""} <span class="tv-dim">${esc(tHostRole(h.id))}</span>`);
    }
    for (const r of st.routes.filter((x) => x.ok === false && !x.blocked)) {
      item("bad", `<b>${esc(host(r.url))}</b> ${esc(t("routeDown"))} <span class="tv-dim">${esc(r.error ?? String(r.status ?? ""))}</span>`);
    }
    if (st.routes.some((r) => r.blocked)) item("warn", `<b>${esc(t("blockade"))}</b> <span class="tv-dim">${esc(t("blockadeHint"))}</span>`);
    const alerts = [...st.hosts.flatMap((h) => h.alerts), ...st.strayAlerts].filter(firing).sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
    for (const a of alerts.filter((x) => x.level !== "info")) {
      item(
        a.level === "critical" ? "bad" : "warn",
        `<span class="tv-lvl tv-lvl-${a.level}">${esc(tLevel(a.level))}</span> <b>${esc(a.name)}</b>${a.host ? ` · ${esc(a.host)}` : ""}${a.since ? ` <span class="tv-dim">${esc(ago(Date.parse(a.since)))}</span>` : ""}${a.summary ? `<div class="tv-quote">${esc(a.summary)}</div>` : ""}${snoozeAlert(a)}`,
      );
    }
    for (const p of waitingPulls(st)) item("warn", `<b>${pullLink(p, `${p.repo} #${p.number}`)}</b> ${esc(p.title)} · ${pullNotes(p).join(" · ")}`);
    for (const q of lowQuotaTexts(st)) item("warn", `<b>${esc(q.title)}</b> <span class="tv-dim">${esc(q.note)}</span>`);
    for (const h of st.hosts.filter((x) => x.tunnelConnections === 0)) item("bad", `<b>${esc(t("tunnel"))} ${esc(h.id)}</b> ×0`);
    for (const h of st.hosts.filter((x) => x.tunnelStale !== null)) item("warn", `<b>${esc(h.id)}</b>: ${esc(tunnelText(h))}`);
    for (const h of st.hosts.filter((x) => x.up !== false && x.containersStale !== null)) item("warn", `<b>${esc(h.id)}</b>: ${esc(staleText(h))}`);
    const down = new Set(st.hosts.filter((h) => h.up === false).map((h) => h.id));
    const stopped = st.hosts.flatMap((h) => h.containers).filter((c) => c.status !== "running" && !down.has(c.host));
    if (stopped.length) {
      item("warn", `<b>${stopped.length} ${esc(t("stoppedShort"))}</b>: ${stopped.map((c) => `${esc(c.name)} <span class="tv-dim">(${esc(c.host)}, ${esc(t(statusKey(c.status)))})</span>`).join(", ")}`);
    }
    const fixable = st.hosts.flatMap((h) => h.containers).filter(fixUrgent);
    if (fixable.length) {
      item("bad", `<b>${fixable.length} ${esc(t("fixableCves"))}</b>: ${fixable.map((c) => `${esc(c.name)} <span class="tv-dim">(${esc(c.host)})</span>`).join(", ")} · <a href="#tv-vulns" data-sec="vulns">${esc(t("seeAll"))}</a>`);
    }
    for (const i of st.health.filter((x) => x.level !== "ok")) {
      item(i.level === "bad" ? "bad" : "warn", `<b>${esc(healthKind(i))}: ${esc(i.subject)}</b> <span class="tv-dim">${esc(healthText(i))}</span>`);
    }
    for (const f of fillingUp(st)) {
      item("warn", `<b>${esc(f.host)}</b>: ${esc(t("diskSoon").replace("{d}", String(f.days)))} <span class="tv-dim">${esc(f.mount)} · ${esc(t("diskPace").replace("{g}", String(f.gibPerDay)))}</span>`);
    }
    const fresh = newLanDevices(st.lan);
    if (fresh.length) {
      item("warn", `<b>${fresh.length} ${esc(t(fresh.length === 1 ? "lanNewChip" : "lanNewChipN"))}</b>: ${fresh.map((d) => `${esc(lanName(d))} <span class="tv-dim">(${esc(tWhat(d.what, d.brand))}, ${esc(d.ip)})</span>`).join(", ")}`);
    }
    for (const k of failingSources(st)) {
      const v = st.sources[k];
      item("warn", `<b>${esc(sourceName(k))}: ${esc(t("stale"))}</b> <span class="tv-dim">${esc(v.error ?? "")}${v.at ? ` · ${esc(t("dataFrom"))} ${esc(ago(v.at))}` : ""}</span>`);
    }
    if (!st.settings.hosts.length) item("warn", esc(t("noHostsYet")));
    const tip = nextJobText(st);
    return `${tip ? `<p class="tv-tip">⛽ <b>${esc(tip.title)}</b> <span class="tv-dim">${esc(tip.note)}</span></p>` : ""}${items.length ? `<ul class="tv-now">${items.join("")}</ul>` : `<p class="tv-ok">✓ ${esc(t("nothingPending"))}</p>`}${snoozedHtml(st.snoozed)}`;
  }

  // --- areas ---------------------------------------------------------------------------------

  private table(head: string[], rows: string[][], cls: (i: number) => string = () => ""): string {
    return `<div class="tv-wrap"><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((r, i) => `<tr class="${cls(i)}">${r.map((c, j) => (c ? `<td data-label="${esc(head[j])}">${c}</td>` : `<td class="tv-blank"></td>`)).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  private sessions(st: HoloState): string {
    const list = st.sessions
      .filter((s) => s.state !== "ended")
      .sort((a, b) => SESSION_ORDER[a.state] - SESSION_ORDER[b.state] || (b.stateSince ?? 0) - (a.stateSince ?? 0));
    if (!list.length) return `<p class="tv-dim">${esc(t("noSessions"))}</p>`;
    const state = (s: Session) => `<span class="tv-st tv-st-${s.state}">${esc(tSessionState(s.state))}</span> <span class="tv-dim">${esc(ago(s.stateSince))}</span>`;
    return this.table(
      [t("colName"), t("colState"), t("colHost"), t("project"), t("lastOrder")],
      list.map((s) => [
        `<b>${esc(s.name)}</b>${s.pr ? ` <a href="${esc(s.pr.url)}" target="_blank" rel="noreferrer">PR #${s.pr.number}</a>${s.pr.state ? ` <span class="tv-dim">${esc(t(({ open: "prOpen", draft: "prDraft", merged: "prMerged", closed: "prClosed" } as const)[s.pr.state]))}</span>` : ""}` : ""}`,
        state(s),
        esc(s.host),
        esc(s.project),
        `<span class="tv-clip">${esc(s.state === "waiting" && s.message ? s.message : (s.lastPrompt ?? s.mission ?? ""))}</span>`,
      ]),
      (i) => (list[i].state === "offline" ? "tv-off" : ""),
    );
  }

  private machines(st: HoloState): string {
    const rows = st.hosts.map((h) => {
      const running = h.containers.filter((c) => c.status === "running").length;
      const firingAlerts = h.alerts.filter(firing);
      const forecast = trendOf(h.id)?.forecast;
      const notes = [
        h.uptimeS !== null ? `${esc(t("uptime"))} ${esc(duration(h.uptimeS))}` : "",
        h.gpu ? `GPU ${pct(h.gpu.load)}${h.gpu.tempC !== null ? ` · ${h.gpu.tempC} °C` : ""}` : "",
        h.tunnelConnections !== null ? `<span class="${h.tunnelConnections ? "" : "tv-bad"}">${esc(t("tunnel"))} ×${h.tunnelConnections}</span>` : "",
        forecast ? `<span class="${forecast.days < 30 ? "tv-warn" : ""}">${esc(t("diskSoon").replace("{d}", String(forecast.days)))}</span>` : "",
        firingAlerts.length ? `<span class="${firingAlerts.some((a) => a.level === "critical") ? "tv-bad" : "tv-warn"}">${firingAlerts.length} ${esc(t("alertsN"))}</span>` : "",
        h.containers.some((c) => c.update) ? `<span class="tv-upd">▲ ${h.containers.filter((c) => c.update).length}</span>` : "",
      ].filter(Boolean);
      const gauges = h.cpu === null && h.mem === null && h.disk === null
        ? `<span class="tv-dim">—</span>`
        : [h.cpu, h.mem, h.disk].map((v, i) => `<span class="tv-g ${level(v, i === 1 ? memNormal(st, h.id) : null)}">${pct(v)}</span>`).join(" · ");
      return [
        `<b>${esc(h.id)}</b><div class="tv-dim tv-small">${esc(tHostRole(h.id))}</div>`,
        h.up === false ? `<span class="tv-bad">${esc(t("down"))}</span>` : h.up ? `<span class="tv-good">${esc(t("up"))}</span>` : `<span class="tv-dim">${esc(t("unknown"))}</span>`,
        gauges,
        h.containersStale !== null ? `<span class="tv-warn">${esc(t("unknown"))}</span>` : h.containers.length ? `${running}/${h.containers.length} ${esc(t("running"))}` : "",
        notes.join(" · "),
      ];
    });
    return this.table([t("colHost"), t("colState"), t("colLoad"), t("colContainers"), t("colNotes")], rows, (i) => (st.hosts[i].up === false ? "tv-badrow" : ""));
  }

  private sites(st: HoloState): string {
    if (!st.routes.length) return "";
    const order = (ok: boolean | null, blocked: boolean) => (ok === false && !blocked ? 0 : blocked ? 1 : 2);
    const list = [...st.routes].sort((a, b) => order(a.ok, a.blocked) - order(b.ok, b.blocked));
    return `<ul class="tv-sites">${list
      .map((r) => {
        const tone = r.ok ? "tv-good" : r.blocked ? "tv-warn" : "tv-bad";
        const what = r.ok ? t("routeUp") : r.blocked ? t("routeBlocked") : t("routeDown");
        return `<li><span class="${tone}">●</span> <a href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(host(r.url))}</a> <span class="tv-dim">${esc(what)}${r.status ? ` · ${r.status}` : r.error ? ` · ${esc(r.error)}` : ""}${r.ms !== null ? ` · ${r.ms} ms` : ""}</span></li>`;
      })
      .join("")}</ul>`;
  }

  private updates(st: HoloState): string {
    const list = st.hosts
      .flatMap((h) => h.containers)
      .filter((c): c is Container & { update: NonNullable<Container["update"]> } => !!c.update)
      .sort((a, b) => (KIND_RANK[a.update.kind] ?? 3) - (KIND_RANK[b.update.kind] ?? 3) || a.host.localeCompare(b.host));
    if (!list.length) return "";
    return this.table(
      [t("colName"), t("colHost"), t("colFrom"), t("colTo"), ""],
      list.map((c) => [`<b>${esc(c.name)}</b><div class="tv-dim tv-small">${esc(c.image)}</div>`, esc(c.host), `<code>${esc(c.tag)}</code>`, `<code>${esc(c.update.tag)}</code>`, `<span class="kind k-${esc(c.update.kind)}">${esc(updateKind(c.update.kind))}</span>`]),
    );
  }

  private vulns(st: HoloState): string {
    const list = st.hosts
      .flatMap((h) => h.containers)
      .filter((c) => (c.vulns?.critical ?? 0) > 0)
      .sort((a, b) => Number(fixUrgent(b)) - Number(fixUrgent(a)) || b.vulns!.fixableCritical - a.vulns!.fixableCritical || b.vulns!.critical - a.vulns!.critical);
    if (!list.length) return "";
    return this.table(
      [t("colName"), t("colHost"), t("image"), t("vulns")],
      list.map((c) => [`<b>${esc(c.name)}</b>`, esc(c.host), `<code>${esc(c.image)}:${esc(c.tag)}</code>`, `<span class="${fixUrgent(c) ? "tv-bad" : c.vulns!.fixableCritical ? "tv-warn" : ""}">${esc(severityText({ ...c.vulns!, medium: 0, low: 0 }))}${c.vulns!.fixableCritical ? `<div class="tv-small">${esc(fixText(c))}</div>` : ""}</span>`]),
      (i) => (list[i].vulns!.fixableCritical ? "" : "tv-off"),
    );
  }

  private health(st: HoloState): string {
    if (!st.health.length) return "";
    return this.table(
      [t("colName"), t("colWhat"), t("colState")],
      st.health.map((i) => [`<b>${esc(i.subject)}</b>`, esc(healthKind(i)), `<span class="${i.level === "ok" ? "tv-good" : i.level === "bad" ? "tv-bad" : "tv-warn"}">●</span> ${esc(healthText(i))}`]),
    );
  }

  private pulls(st: HoloState): string {
    if (!st.pulls.length) return "";
    return this.table(
      [t("colName"), "PR", t("colState"), t("colSeen")],
      st.pulls.map((p) => [`<b>${esc(p.title)}</b>`, pullLink(p, `${p.repo} #${p.number}`), pullNotes(p).join(" · "), `<span class="tv-dim">${esc(ago(p.updatedAt))}</span>`]),
    );
  }

  private quotas(st: HoloState): string {
    if (!st.quotas.length) return "";
    const tone = (left: number | null) => ({ "": "", warn: "warn", crit: "bad" })[quotaLevel(left)];
    return this.table(
      [t("colName"), t("quotaTitle"), t("colNotes")],
      st.quotas.flatMap((q) => [
        ...q.limits.map((l) => [`<b>${esc(quotaName(q, l))}</b>`, `${esc(quotaWindow(l))}: <span class="tv-g ${tone(l.left)}">${esc(quotaUsed(l))}</span>`, `<span class="tv-dim">${esc([quotaPaceText(l), quotaReset(l)].filter(Boolean).join(" · "))}</span>`]),
        ...(q.error ? [[`<b>${esc(quotaName(q))}</b>`, `<span class="tv-warn">${esc(quotaError(q))}</span>`, `<span class="tv-dim">${esc(q.error)}</span>`]] : []),
      ]),
    );
  }

  private worktrees(st: HoloState): string {
    if (!st.worktrees.length) return "";
    const spare = spareMb(st.worktrees);
    return `${spare ? `<p class="tv-dim">${esc(t("wtSpare"))}: ${esc(size(spare))}</p>` : ""}${this.table(
      [t("colName"), t("project"), "", t("colState")],
      st.worktrees.map((w) => [`<b>${esc(worktreeName(w))}</b><div class="tv-dim tv-small">${esc(w.path)}</div>`, esc(w.repo), `<span class="tv-nowrap">${esc(size(w.mb))}</span>`, `${w.spare ? `<span class="tv-warn">●</span> ` : ""}${worktreeNotes(w).join(" · ")}`]),
    )}`;
  }

  private lan(st: HoloState): string {
    if (!st.lan.length) return `<p class="tv-dim">${esc(t(st.sources.lan.off ? "lanOff" : "lanNoDevices"))}</p>`;
    const fresh = new Set(newLanDevices(st.lan, 7 * 86400_000).map((d) => d.mac));
    const online = st.lan.filter((d) => d.online).length;
    const scheme = (port: number, cert: unknown) => (cert || [443, 5001, 8443].includes(port) ? "https" : "http");
    const serves = (d: LanDevice, titles = lanTitles(d)) =>
      d.ports
        .filter((p) => (p.web?.title && titles.includes(p.web.title)) || p.banner || [445, 3389, 631, 9100, 1883, 32400].includes(p.port))
        .map((p) => {
          const label = p.web?.title && titles.includes(p.web.title) ? p.web.title : p.banner ? p.banner.replace(/^SSH-2\.0-/, "SSH ") : p.service;
          return p.web
            ? `<a href="${esc(`${scheme(p.port, p.web.cert)}://${d.ip}:${p.port}/`)}" target="_blank" rel="noreferrer">${esc(label)}</a><span class="tv-dim">:${p.port}</span>`
            : `${esc(label)}<span class="tv-dim">:${p.port}</span>`;
        })
        .join(", ");
    return `<p class="tv-dim">${online} ${esc(t("lanSummary"))}${st.sources.lan.at ? ` · ${esc(t("lanScanned").toLowerCase())} ${esc(ago(st.sources.lan.at))}` : ""}</p>
      ${this.table(
        [t("colName"), t("colWhat"), t("colIp"), t("lanModel"), t("lanServices"), t("colSeen")],
        st.lan.map((d) => [
          `<button class="tv-pick" data-pick="${esc(pickKey({ type: "lan", device: d }))}">${lanRealName(d) ? `<b>${esc(lanRealName(d))}</b>` : esc(t("noName"))}</button>${fresh.has(d.mac) ? ` <span class="tv-new">${esc(t("lanNew"))}</span>` : ""}${d.host && d.names[0] && d.names[0].toLowerCase() !== d.host ? `<div class="tv-dim tv-small">${esc(d.names[0])}</div>` : ""}`,
          esc(tWhat(d.what, d.brand)),
          `<code>${esc(d.ip)}</code>`,
          esc(d.model ?? d.ha?.model ?? (d.randomMac ? t("lanRandomMac") : "")),
          serves(d),
          d.online ? `<span class="tv-good tv-nowrap">●</span>` : `<span class="tv-dim tv-nowrap">${esc(ago(d.lastSeen))}</span>`,
        ]),
        (i) => (st.lan[i].online ? "" : "tv-off"),
      )}`;
  }

  private log(st: HoloState): string {
    if (!st.events.length) return "";
    const fmt = (at: number) => new Date(at).toLocaleString(getLang(), { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return `<ul class="tv-log">${st.events
      .slice(0, 40)
      .map((e) => {
        const tone = e.kind === "alert_firing" ? (e.level === "critical" ? "tv-bad" : e.level === "info" ? "" : "tv-warn") : e.kind.endsWith("_down") ? "tv-bad" : "";
        return `<li><time>${esc(fmt(e.at))}</time> <span class="${tone}">${esc(tEvent(e.kind, e.subject, e.host, e.detail, e.level))}</span></li>`;
      })
      .join("")}</ul>`;
  }
}
