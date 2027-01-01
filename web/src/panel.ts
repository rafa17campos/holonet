// HTML overlay: header, priority strip, side panel (full-screen pages on
// phones, see showPage) with tabs and detail cards, tooltip, ticker, map controls and the legend.

import { fixAction, fixUrgent, fixWaiting } from "../../shared/fix.ts";
import type { Alert, Container, Faction, HealthItem, HoloState, HostState, JobTask, LanDevice, Route, Session, Settings, SourceKey } from "../../shared/types.ts";
import { addRow, containerForm, deleteHost, hostForm, lanForm, newHost, putSettings, removeRow, setPath, settingsHtml, settlePlaces } from "./editor.ts";
import { ago, duration, getLang, setLang, fixCount, fixText, severityText, t, tEvent, tFaction, tFactionRole, tHostRole, tLanKind, tLevel, tSessionState, tWhat, updateKind, worstText } from "./i18n.ts";
import { LAN_KIND_ORDER, lanName, lanTitles, newLanDevices } from "./landevices.ts";
import { legendHtml } from "./legend.ts";
import { factionColor, pickKey, statusKey, type Pick } from "./scene.ts";
import { DigestView } from "./digestview.ts";
import { consoleHelpHtml } from "./console.ts";
import { eventGroup, eventKey, eventPick, foldEvents, type LogGroup } from "./eventlog.ts";
import { containerIssues, hostIssues } from "./issues.ts";
import { isPocket, type Move, type Nav, type Page } from "./nav.ts";
import { heroUrl, spriteUrl } from "./portraits.ts";
import { fillingUp, forecastNote, healthKind, healthText, staleText } from "./health.ts";
import { fill, swap } from "./fill.ts";
import { allAsked, failingSources, sourceName, sourceNote, sourceShort, sourceStale, sourcesOn, unasked } from "./sources.ts";
import { gaugeLevel, memNormal } from "./levels.ts";
import { Search } from "./search.ts";
import { sparkline, trendOf } from "./trends.ts";
import { fuelTexts, lowQuotaTexts, nextJobText, quotasHtml } from "./quotas.ts";
import { pullsChip, pullsHtml, unfoldWorktrees, worktreesChip, worktreesHtml } from "./repos.ts";
import { alertTask, containerTask, updatesTask } from "./tasks.ts";
import { VulnView } from "./vulnview.ts";
import { AccountView } from "./accountview.ts";
import { canEdit, canLaunch } from "./auth.ts";
import { SnoozeView, snoozeAlert, snoozeUpdate, snoozedHtml, snoozedUpdate, unfoldSnoozed } from "./snoozeview.ts";
import { JobsView } from "./jobsview.ts";
import { MergeView } from "./mergeview.ts";
import { PocketList } from "./pocketlist.ts";
import { parseView, viewPage, viewTitle, type ViewId } from "./consoleviews.ts";

export type Tab = "fleet" | "systems" | "threats" | "routes" | "lan" | "log";
/** A list inside a tab that a chip can lead to; the console has a view for each. */
export type ListSection = "quotas" | "pulls" | "worktrees" | "updates" | "stopped" | "health" | "cves" | "sources";
type LogFilter = "all" | LogGroup;

const TABS: Tab[] = ["fleet", "systems", "threats", "routes", "lan", "log"];
/** Where the strip leads for each source: the tab that shows its data. */
const SOURCE_TAB: Record<SourceKey, Tab> = { prometheus: "systems", grafana: "threats", sessions: "fleet", routes: "routes", lan: "lan", github: "fleet", quotas: "fleet", launcher: "fleet" };
/** The tab of the panel that has what each list of the console does. */
const VIEW_TAB: Record<ViewId, Tab> = {
  home: "fleet", sessions: "fleet", containers: "systems", machines: "systems", alerts: "threats", cves: "threats", updates: "systems", sites: "routes",
  lan: "lan", log: "log", health: "systems", pulls: "fleet", worktrees: "systems", quotas: "fleet", sources: "systems",
};
/** Lights it up for a moment: without it, one already in view looks like a dead click. */
const flash = (el: HTMLElement | null) => void el?.animate([{ background: "rgba(127, 227, 255, 0.45)" }, { background: "transparent" }], 1200);
/** Pages that lie over whatever was open instead of taking its place. */
const DIALOGS = ["settings", "search", "legend", "digest"];

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const pct = (v: number | null) => (v === null ? t("none") : `${Math.round(v * 100)}%`);
const shortUrl = (u: string) => u.replace(/^https?:\/\//, "");

const FACTIONS: Faction[] = ["bb8", "protocol", "astromech", "probe", "trooper", "hunter", "jawa"];
const SESSION_ORDER = { waiting: 0, busy: 1, idle: 2, offline: 3, ended: 4 } as const;

const isDown = (h: HostState) => h.up === false;
const isStopped = (c: Container) => c.status !== "running";
const firing = (a: Alert) => a.state === "Alerting";
const firingAt = (level: Alert["level"]) => (a: Alert) => firing(a) && a.level === level;
const LEVEL_ORDER = { critical: 0, warning: 1, info: 2 } as const;
/** Critical first, then firing before pending. */
const byUrgency = (a: Alert, b: Alert) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || Number(firing(b)) - Number(firing(a));

export interface PanelCallbacks {
  /** A row was chosen in the panel: select it on the map and bring it into view. */
  onSelect: (pick: Pick | null) => void;
  onResetView: () => void;
  onZoom: (factor: number) => void;
  onLangChange: () => void;
  /** Phones: a page was opened or closed. */
  onPage: () => void;
  /** The Text/Map button. */
  onTextMode: (on: boolean) => void;
  /** A chip of the header was used in text mode: `to` is a pick, "#" and a list, or nothing. */
  onTextGo: (tab: Tab, to: string) => void;
  /** Text mode: show this pick; null = ask what to look for. */
  onTextPick: (pick: string | null) => void;
  /** Text mode: its card was closed or shows something else. */
  onTextCard: () => void;
  /** The server took new settings: show them without waiting for the stream. */
  onSettingsSaved: (settings: Settings) => void;
}

/** What the open stream looks like, for the "no signal" banner. */
export interface LinkStatus {
  stale: boolean;
  lastMessageAt: number | null;
}

export class Panel {
  private state: HoloState | null = null;
  private tab: Tab = (localStorage.getItem("holonet.tab") as Tab | null) ?? "fleet";
  private logFilter: LogFilter = "all";
  private selected: Pick | null = null;
  private source: SourceKey | null = null;
  private link: LinkStatus = { stale: false, lastMessageAt: null };
  /** Phones: the page open under any dialog, and how far each one was scrolled. */
  private under: Page = null;
  private scrolls = new Map<string, number>();
  textMode = localStorage.getItem("holonet.view") === "text";
  /** The card being edited (its pick key) and the settings window: both work on `draft`. */
  private editKey: string | null = null;
  /** The draft as it was when the card's form opened. */
  private draftBase = "";
  /** Text mode: a card of the console's own, for what is not on the map. */
  private plain: { key: string; html: string } | null = null;
  private settingsOpen = false;
  private draft: Settings | null = null;
  /** CVEs of the container card, with "not applicable" marks (OpenVEX, kept by vulnwatch). */
  private vulns = new VulnView(() => this.renderDetail(true));
  private els: {
    header: HTMLElement;
    sources: HTMLElement;
    clock: HTMLElement;
    strip: HTMLElement;
    signal: HTMLElement;
    tabs: HTMLElement;
    body: HTMLElement;
    detail: HTMLElement;
    tooltip: HTMLElement;
    ticker: HTMLElement;
    panel: HTMLElement;
    legend: HTMLElement;
  };

  private cb: PanelCallbacks;
  private lastFocus: HTMLElement | null = null;
  private digest: DigestView;
  private search: Search;
  private nav: Nav;
  private accountView: AccountView;
  private jobs: JobsView;
  /** The server has a newer page than this one. */
  private outdated = false;
  /** Phones: the lists of the console. */
  private lists: PocketList;

  constructor(root: HTMLElement, nav: Nav, cb: PanelCallbacks) {
    this.cb = cb;
    this.nav = nav;
    nav.listen((page, how) => this.showPage(page, how));
    root.insertAdjacentHTML(
      "beforeend",
      `<div class="hud-top">
        <header class="hud-header">
          <div class="brand"><span class="logo" aria-hidden="true">◎</span><div><h1></h1><p></p></div></div>
          <div class="hud-meta"><span class="clock"></span><span class="sources"></span>
            <button class="btn find">⌕</button><button class="btn view" aria-pressed="false"></button><button class="btn gear" aria-haspopup="dialog">⚙</button><button class="btn help" aria-haspopup="dialog">?</button><button class="btn lang"></button><button class="btn toggle" aria-controls="panel">☰</button></div>
        </header>
        <nav class="strip" aria-live="polite"></nav>
        <div class="signal" role="status" hidden></div>
        <div class="new-version" role="status"></div>
      </div>
      <aside class="panel" id="panel">
        <header class="pk-bar"><button class="pk-back"></button><strong></strong></header>
        <nav class="tabs" role="tablist"></nav>
        <section class="detail" hidden></section>
        <section class="body" role="tabpanel"></section>
      </aside>
      <div class="mapctl">
        <button class="btn zin">+</button><button class="btn zout">−</button><button class="btn reset">◎</button>
      </div>
      <div class="legend" role="dialog" aria-modal="true" hidden></div>
      <div class="legend settings-dlg" role="dialog" aria-modal="true" hidden><div class="legend-card"><button class="close">✕</button><h2></h2><div class="settings-body"></div></div></div>
      <div class="tooltip" hidden></div>
      <footer class="ticker" role="button" tabindex="0"></footer>`,
    );
    const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
    this.els = {
      header: q(".hud-header"),
      sources: q(".sources"),
      clock: q(".clock"),
      strip: q(".strip"),
      signal: q(".signal"),
      tabs: q(".tabs"),
      body: q(".body"),
      detail: q(".detail"),
      tooltip: q(".tooltip"),
      ticker: q(".ticker"),
      panel: q(".panel"),
      legend: q(".legend"),
    };
    this.lists = new PocketList(this.els.panel, () => this.state);
    // the CVE list of a container card handles its own buttons and fields
    for (const type of ["click", "change", "toggle"]) {
      this.els.detail.addEventListener(
        type,
        (e) => {
          const p = this.selected;
          if (p?.type === "container" && this.vulns.handle(e, p.container)) e.stopPropagation();
        },
        type === "toggle",
      );
    }
    q(".reset").addEventListener("click", () => cb.onResetView());
    q(".new-version").addEventListener("click", (e) => (e.target as HTMLElement).closest("button") && this.loadNewVersion());
    q(".zin").addEventListener("click", () => cb.onZoom(1.4));
    q(".zout").addEventListener("click", () => cb.onZoom(1 / 1.4));
    q(".lang").addEventListener("click", () => {
      setLang(getLang() === "es" ? "en" : "es");
      cb.onLangChange();
      if (!this.els.legend.hidden) this.els.legend.innerHTML = this.helpHtml();
      if (this.settingsOpen) this.renderSettings();
      this.digest.render();
      this.renderStatic();
      this.render();
    });
    q(".toggle").addEventListener("click", () => {
      document.body.classList.toggle("panel-hidden");
    });
    q(".pk-back").addEventListener("click", () => nav.back());
    this.bindHops();
    q(".help").addEventListener("click", () => this.showLegend(this.els.legend.hasAttribute("hidden")));
    q(".view").addEventListener("click", () => {
      this.textMode = !this.textMode;
      localStorage.setItem("holonet.view", this.textMode ? "text" : "map");
      this.renderStatic();
      // a card is of the view it was opened in, unless there is something half written in it
      if (!this.editKey) {
        this.selected = null;
        this.plain = null;
        cb.onSelect(null);
      }
      this.render();
      cb.onTextMode(this.textMode);
    });
    this.els.legend.addEventListener("click", (e) => {
      if (e.target === this.els.legend || (e.target as HTMLElement).closest(".legend-card .close")) this.showLegend(false);
    });
    this.els.legend.addEventListener("keydown", (e) => this.trapFocus(e));
    this.digest = new DigestView(root, () => this.state && nextJobText(this.state), () => this.render(), () => this.leave("digest", () => this.digest.show(false)));
    this.search = new Search(root, () => this.state, (key) => this.jump(key), () => this.leave("search", () => this.search.close()));
    q(".find").addEventListener("click", () => (isPocket() ? nav.open("search") : this.textMode ? cb.onTextPick(null) : this.search.open(this.state)));
    q(".gear").addEventListener("click", () => this.openSettings(true));
    const dlg = q(".settings-dlg");
    dlg.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("[data-lang]")) return q<HTMLButtonElement>(".lang").click();
      if (target.closest("[data-legend]")) {
        if (isPocket()) return nav.replace("legend");
        this.openSettings(false);
        return this.showLegend(true);
      }
      if (e.target === dlg || target.closest(".settings-dlg > .legend-card > .close")) this.openSettings(false);
    });
    this.accountView = new AccountView(root);
    this.jobs = new JobsView(root);
    new MergeView(root);
    new SnoozeView(root);
    this.bindEditor(root);
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (!this.els.legend.hidden) this.showLegend(false);
      else if (this.settingsOpen) this.openSettings(false);
      else if (this.editKey) this.stopEditing();
      else if (this.digest.open) this.digest.show(false);
      else if (this.selected && !this.textMode) this.choose(null);
      else return;
      e.preventDefault(); // the console has nothing left to close
    });
    if (!isPocket() && !localStorage.getItem("holonet.legendSeen")) this.showLegend(true);

    this.els.tabs.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-tab]");
      if (b) this.setTab(b.dataset.tab as Tab, true);
    });
    this.els.tabs.addEventListener("keydown", (e) => {
      const i = TABS.indexOf(this.tab);
      const next = e.key === "ArrowRight" ? TABS[(i + 1) % TABS.length] : e.key === "ArrowLeft" ? TABS[(i + TABS.length - 1) % TABS.length] : null;
      if (!next) return;
      e.preventDefault();
      this.setTab(next, true);
      this.els.tabs.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus();
    });
    this.els.strip.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-digest]")) return this.digest.show(true);
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-go]");
      if (!b) return;
      const [tab, to] = [b.dataset.go!.slice(0, b.dataset.go!.indexOf("|")), b.dataset.go!.slice(b.dataset.go!.indexOf("|") + 1)];
      if (this.textMode) return this.cb.onTextGo(tab as Tab, to);
      const section = to.startsWith("#") ? (to.slice(1) as ListSection) : null;
      document.body.classList.remove("panel-hidden");
      this.setTab(tab as Tab, true);
      if (section) this.scrollToSection(section);
      else if (!to) this.els.body.scrollTop = 0;
      else this.choose(this.resolve(to));
    });
    this.els.sources.addEventListener("click", (e) => {
      if (isPocket()) return nav.open(viewPage("sources"));
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-src]");
      if (!b) return;
      if (this.textMode) return this.cb.onTextGo("systems", "#sources");
      this.source = this.source === b.dataset.src ? null : (b.dataset.src as SourceKey);
      this.render();
    });
    this.els.ticker.addEventListener("click", () => this.tickerGo());
    this.els.ticker.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this.tickerGo();
      }
    });
    root.addEventListener("toggle", (e) => {
      const d = e.target as HTMLElement;
      if (d.matches?.("details.h-ok")) this.healthOpen = (d as HTMLDetailsElement).open;
    }, true);
    // rows in lists carry data-pick; resolve them against the current state
    root.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const copy = target.closest<HTMLElement>("[data-copy]");
      if (copy) {
        void navigator.clipboard?.writeText(copy.dataset.copy!).then(() => {
          copy.textContent = t("copied");
          setTimeout(() => (copy.textContent = copy.dataset.label ?? t("copy")), 1500);
        });
        return;
      }
      const filter = target.closest<HTMLElement>("[data-filter]");
      if (filter) {
        this.logFilter = filter.dataset.filter as LogFilter;
        this.render();
        return;
      }
      if (target.closest(".detail .close")) {
        this.choose(null);
        return;
      }
      const el = target.closest<HTMLElement>("[data-pick]");
      if (el && !target.closest("a, [data-snooze], [data-wake]")) {
        if (el.closest(".digest")) this.jump(el.dataset.pick!);
        else this.choose(this.resolve(el.dataset.pick!));
      }
    });
    root.addEventListener("keydown", (e) => {
      if ((e.target as HTMLElement).closest("[data-snooze], [data-wake]")) return;
      const el = (e.target as HTMLElement).closest<HTMLElement>("[data-pick]");
      if (el && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        if (el.closest(".digest")) this.jump(el.dataset.pick!);
        else this.choose(this.resolve(el.dataset.pick!));
      }
    });
    setInterval(() => this.tick(), 1000);
    this.renderStatic();
  }

  get panelWidth(): number {
    return isPocket() || document.body.classList.contains("panel-hidden") ? 0 : this.els.panel.offsetWidth;
  }

  setState(state: HoloState): void {
    this.state = state;
    // keep the selection pointing at fresh data
    if (this.selected) this.selected = this.resolve(pickKey(this.selected)) ?? this.selected;
    this.render();
  }

  setLink(link: LinkStatus): void {
    const changed = link.stale !== this.link.stale;
    this.link = link;
    if (changed) this.render();
  }

  /** Something was picked on the map: open its card, its tab and its row. */
  selectFromMap(pick: Pick | null): void {
    if (isPocket()) {
      if (pick) this.nav.open(pickKey(pick));
      return;
    }
    // the map has already moved to the new one
    if (!this.leaveForm(pick)) return this.cb.onSelect(this.selected);
    if (pick?.type === "quotas") return this.showQuotas();
    this.selected = pick;
    if (pick) {
      const tab = this.tabFor(pick);
      if (tab) this.setTab(tab, false);
    }
    this.render();
    this.scrollToSelected();
  }

  showTooltip(pick: Pick | null, x: number, y: number): void {
    const tip = this.els.tooltip;
    if (!pick) {
      tip.hidden = true;
      return;
    }
    tip.innerHTML = this.tooltipHtml(pick);
    tip.hidden = false;
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    tip.style.left = `${Math.min(window.innerWidth - w - 8, x + 14)}px`;
    tip.style.top = `${Math.min(window.innerHeight - h - 8, y + 14)}px`;
  }

  /** From the search or the summary: show it wherever we are. */
  private jump(key: string): void {
    if (key.startsWith("view:")) return this.jumpToRow(key);
    const pick = this.resolve(key);
    if (!pick) return;
    if (isPocket()) return this.nav.page === "search" ? this.nav.replace(key) : this.nav.open(key);
    if (!this.leaveForm(pick)) return;
    if (this.textMode) return this.cb.onTextPick(key);
    if (pick.type === "quotas") return this.showQuotas();
    const tab = this.tabFor(pick);
    if (tab) this.setTab(tab, false);
    document.body.classList.remove("panel-hidden");
    this.choose(pick);
    this.scrollToSelected();
  }

  /** The same for what has no card: its row, in the list that has it. */
  private jumpToRow(page: string): void {
    if (isPocket()) {
      if (this.nav.page === "search") return this.nav.replace(page);
      if (this.nav.page !== page) return this.nav.open(page);
      // already there, but perhaps filtered out or out of sight
      this.lists.show(page, true);
      this.lists.render();
      return void this.lists.reveal();
    }
    const to = parseView(page);
    if (!to || !this.leaveForm(null)) return;
    if (this.textMode) return this.cb.onTextPick(page);
    // what is folded or filtered out would not be seen
    if (to.id === "worktrees") unfoldWorktrees();
    if (to.id === "health") this.healthOpen = true;
    if (to.key?.startsWith("put:")) unfoldSnoozed();
    if (to.id === "log") this.logFilter = "all";
    const source = to.id === "sources" ? (to.key?.replace(/^src:/, "") as SourceKey | undefined) : undefined;
    if (source) this.source = source;
    this.selected = null;
    this.cb.onSelect(null);
    document.body.classList.remove("panel-hidden");
    this.setTab(source ? SOURCE_TAB[source] : VIEW_TAB[to.id], false);
    this.render();
    const row = [...this.els.body.querySelectorAll<HTMLElement>("[data-key]")].find((el) => el.dataset.key === to.key);
    if (!row) return this.scrollToSection(to.id);
    row.scrollIntoView({ block: "center" });
    flash(row);
  }

  /** A row was chosen in the panel. */
  private choose(pick: Pick | null): void {
    if (isPocket()) return pick ? this.nav.open(pickKey(pick)) : this.nav.back();
    if (!this.leaveForm(pick)) return;
    if (!pick || !this.selected || pickKey(pick) !== pickKey(this.selected)) this.vulns.reset();
    this.selected = pick;
    this.plain = null;
    this.cb.onSelect(pick);
    this.render();
    if (pick) this.els.detail.scrollTop = 0;
    if (this.textMode) this.cb.onTextCard();
  }

  // --- the card, for the console -----------------------------------------------------

  /** Says that there is a newer page than this one; loading it is up to whoever looks. */
  setNewVersion(is: boolean): void {
    this.outdated = is;
    this.renderNewVersion();
  }

  private renderNewVersion(): void {
    fill(document.querySelector<HTMLElement>(".new-version")!, this.outdated ? `<span>${esc(t("newVersion"))}</span><button class="btn primary">${esc(t("reload"))}</button>` : "");
  }

  private loadNewVersion(): void {
    if (!this.leaveForm(null)) return;
    this.digest.keep();
    location.reload();
  }

  get cardKey(): string | null {
    if (!this.textMode) return null;
    return this.plain ? `plain:${this.plain.key}` : this.selected ? `pick:${pickKey(this.selected)}` : null;
  }

  openCard(key: string): "ok" | "stay" | "gone" {
    const pick = this.resolve(key);
    if (!pick) return "gone";
    if (this.cardKey === `pick:${key}`) return "ok";
    if (!this.leaveForm(pick)) return "stay";
    this.choose(pick);
    return "ok";
  }

  openPlain(key: string, html: string): boolean {
    if (this.plain?.key === key && this.plain.html === html) return true;
    if (!this.leaveForm(null)) return false;
    const other = this.plain?.key !== key;
    this.selected = null;
    this.plain = { key, html };
    this.renderDetail();
    if (other) this.els.detail.scrollTop = 0;
    this.cb.onTextCard();
    return true;
  }

  closeCard(): boolean {
    if (!this.leaveForm(null)) return false;
    this.choose(null);
    return true;
  }

  openHelp = () => this.showLegend(true);
  openDigest(): boolean {
    if (this.digest.data) this.digest.show(true);
    return this.digest.data !== null;
  }
  openJobs = (from: HTMLElement) => void this.jobs.show(null, from);

  private setTab(tab: Tab, byUser: boolean): void {
    if (this.tab === tab) return;
    this.tab = tab;
    localStorage.setItem("holonet.tab", tab);
    // the card of a row from another tab would only push this list down
    if (byUser && this.selected && this.tabFor(this.selected) !== tab) {
      this.selected = null;
      this.cb.onSelect(null);
    }
    this.els.body.scrollTop = 0;
    this.render();
  }

  private tabFor(p: Pick): Tab | null {
    switch (p.type) {
      case "session": return "fleet";
      case "host": return "systems";
      case "container": return fixUrgent(p.container) || fixWaiting(p.container) ? "threats" : "systems";
      case "route": case "gate": return "routes";
      case "quotas": return "fleet";
      case "alerts": return "threats";
      case "lan": return "lan";
    }
  }

  private scrollToSelected(): void {
    if (!this.selected) return;
    const key = pickKey(this.selected);
    const row = [...this.els.body.querySelectorAll<HTMLElement>("[data-pick]")].find((el) => el.dataset.pick === key);
    row?.scrollIntoView({ block: "nearest" });
  }

  /** The quotas have no card of their own next to the list that has them all: take the person there. */
  private showQuotas(): void {
    document.body.classList.remove("panel-hidden");
    this.selected = null;
    this.cb.onSelect(null);
    this.setTab("fleet", false);
    this.render();
    this.scrollToSection("quotas");
  }

  /** A list further down a tab. */
  private scrollToSection(section: ListSection | ViewId): void {
    const title = this.els.body.querySelector<HTMLElement>(`[data-section="${section}"]`);
    // the notice of a source that fails is at the top of its tab
    if (!title) this.els.body.scrollTop = 0;
    title?.scrollIntoView({ block: "start" });
    flash(title);
  }

  private tickerGo(): void {
    const waiting = this.waitingSessions()[0];
    if (waiting) {
      this.setTab("fleet", true);
      this.choose({ type: "session", session: waiting });
    } else {
      this.setTab("log", true);
    }
  }

  // --- pages (phones) --------------------------------------------------------------

  /** Close a dialog: back to the page below it when it is one, or just `close`. */
  private leave(page: string, close: () => void): void {
    if (this.nav.page === page) this.nav.back();
    else close();
  }

  /** The history moved: show the page it names, full screen. */
  private showPage(page: Page, how: Move): void {
    if (this.settingsOpen !== (page === "settings")) this.toggleSettings(page === "settings");
    if (this.els.legend.hidden === (page === "legend")) this.toggleLegend(page === "legend");
    if (this.search.isOpen !== (page === "search")) page === "search" ? this.search.open(this.state) : this.search.close();
    if (this.digest.open !== (page === "digest")) this.digest.show(page === "digest");
    if ((page === null || !DIALOGS.includes(page)) && page !== this.under) {
      const list = page?.startsWith("list:") ? (page.slice(5) as Tab) : null;
      const view = parseView(page);
      const scroller = () => (parseView(this.under) ? this.lists.el : this.under?.startsWith("list:") ? this.els.body : this.els.detail);
      if (this.under) this.scrolls.set(this.under, scroller().scrollTop);
      this.under = page;
      this.vulns.reset();
      this.editKey = null;
      if (list) this.tab = list;
      this.selected = page && !list && !view ? this.resolve(page) : null;
      document.body.classList.toggle("pk-page", page !== null);
      document.body.classList.toggle("pk-listing", list !== null);
      document.body.classList.toggle("pk-viewing", view !== null);
      this.lists.show(page, how !== "back");
      this.renderDetail(true);
      this.render();
      if (view && how !== "back" && this.lists.reveal()) return this.cb.onPage();
      scroller().scrollTop = how === "back" && page ? (this.scrolls.get(page) ?? 0) : 0;
    }
    this.cb.onPage();
  }

  /** The window changed between a phone and a desktop layout: start clean. */
  layoutChanged(): void {
    this.nav.home();
    if (!isPocket()) this.tab = (localStorage.getItem("holonet.tab") as Tab | null) ?? "fleet";
    this.render();
  }

  /** Swiping a machine's page sideways goes to the next one. */
  private bindHops(): void {
    const el = this.els.detail;
    let from: { x: number; y: number } | null = null;
    el.addEventListener("touchstart", (e) => {
      const p = e.touches[0];
      // the edges belong to the phone's own back gesture; a form keeps its place
      const free = e.touches.length === 1 && p.clientX > 28 && p.clientX < window.innerWidth - 28 && !el.querySelector("[data-form]");
      from = free && isPocket() && this.selected?.type === "host" ? { x: p.clientX, y: p.clientY } : null;
    }, { passive: true });
    el.addEventListener("touchend", (e) => {
      if (!from) return;
      const dx = e.changedTouches[0].clientX - from.x;
      const dy = e.changedTouches[0].clientY - from.y;
      from = null;
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 2) this.hop(dx < 0 ? 1 : -1);
    }, { passive: true });
    el.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-hop]");
      if (b) this.hop(Number(b.dataset.hop));
    });
  }

  private hop(step: number): void {
    const hosts = this.state?.hosts ?? [];
    const at = this.selected?.type === "host" ? hosts.findIndex((h) => h.id === (this.selected as { id: string }).id) : -1;
    if (at >= 0 && hosts.length > 1) this.nav.replace(`h:${hosts[(at + step + hosts.length) % hosts.length].id}`);
  }

  get digestData() {
    return this.digest.data;
  }

  get digestSeen(): boolean {
    return this.digest.seen;
  }

  private showLegend(open: boolean): void {
    if (open && isPocket()) this.nav.open("legend");
    else if (!open) this.leave("legend", () => this.toggleLegend(false));
    else this.toggleLegend(true);
  }

  /** What the marks of the map mean, or the keys of the console. */
  private helpHtml = () => (this.textMode && !isPocket() ? consoleHelpHtml() : legendHtml());

  private toggleLegend(open: boolean): void {
    const legend = this.els.legend;
    legend.hidden = !open;
    localStorage.setItem("holonet.legendSeen", "1");
    if (open) {
      this.lastFocus = document.activeElement as HTMLElement | null;
      legend.innerHTML = this.helpHtml();
      legend.querySelector<HTMLElement>(".close")?.focus();
    } else {
      this.lastFocus?.focus();
    }
  }

  private trapFocus(e: KeyboardEvent): void {
    if (e.key !== "Tab") return;
    const focusable = [...this.els.legend.querySelectorAll<HTMLElement>("button, a[href], [tabindex='0']")];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  private resolve(key: string): Pick | null {
    const st = this.state;
    if (!st) return null;
    const [kind, rest] = [key.slice(0, 1), key.slice(2)];
    switch (kind) {
      case "c": {
        const [host, ...name] = rest.split("/");
        const c = st.hosts.find((h) => h.id === host)?.containers.find((x) => x.name === name.join("/"));
        return c ? { type: "container", container: c } : null;
      }
      case "s": {
        const s = st.sessions.find((x) => x.key === rest);
        return s ? { type: "session", session: s } : null;
      }
      case "h":
        return { type: "host", id: rest };
      case "r": {
        const r = st.routes.find((x) => x.url === rest);
        return r ? { type: "route", route: r } : null;
      }
      case "a":
        return { type: "alerts", host: rest || null, alerts: rest ? st.hosts.find((h) => h.id === rest)?.alerts ?? [] : st.strayAlerts };
      case "g":
        return { type: "gate" };
      case "q":
        return { type: "quotas" };
      case "l": {
        const d = st.lan.find((x) => x.mac === rest);
        return d ? { type: "lan", device: d } : null;
      }
    }
    return null;
  }

  private renderStatic(): void {
    const h = this.els.header;
    h.querySelector("h1")!.textContent = t("title");
    this.renderNewVersion();
    h.querySelector("p")!.textContent = t("subtitle");
    (h.querySelector(".lang") as HTMLElement).textContent = t("lang");
    const label = (el: Element | null, text: string) => {
      if (!el) return;
      (el as HTMLElement).title = text;
      el.setAttribute("aria-label", text);
    };
    label(h.querySelector(".help"), t("legend"));
    this.els.panel.querySelector(".pk-back")!.textContent = `‹ ${t("pkBack")}`;
    label(h.querySelector(".gear"), t("settingsTitle"));
    label(h.querySelector(".find"), `${t("search")} (/)`);
    const view = h.querySelector<HTMLElement>(".view")!;
    view.textContent = this.textMode ? t("viewMap") : t("viewText");
    view.setAttribute("aria-pressed", String(this.textMode));
    label(view, this.textMode ? t("viewMapHint") : t("viewTextHint"));
    label(document.querySelector(".mapctl .zin"), t("zoomIn"));
    label(document.querySelector(".mapctl .zout"), t("zoomOut"));
    label(document.querySelector(".mapctl .reset"), t("centerMap"));
    document.querySelector("#map")?.setAttribute("aria-label", t("map"));
    this.tick();
  }

  private tick(): void {
    this.els.clock.textContent = new Date().toLocaleTimeString(getLang(), { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    if (this.link.stale) this.renderSignal();
  }

  private waitingSessions(): Session[] {
    return (this.state?.sessions ?? []).filter((s) => s.state === "waiting");
  }

  render(): void {
    const st = this.state;
    this.renderSignal();
    if (!st) {
      fill(this.els.body, `<p class="empty">${esc(t("reconnecting"))}</p>`);
      return;
    }
    const hosts = st.hosts;
    const containers = hosts.flatMap((h) => h.containers);
    const waiting = this.waitingSessions();
    const down = hosts.filter(isDown);
    const stopped = containers.filter((c) => isStopped(c) && !down.some((h) => h.id === c.host));
    const fixable = containers.filter(fixUrgent);
    const waitingFix = containers.filter(fixWaiting);
    const allAlerts = [...hosts.flatMap((h) => h.alerts), ...st.strayAlerts];
    const critAlerts = allAlerts.filter(firingAt("critical"));
    const warnAlerts = allAlerts.filter(firingAt("warning"));
    const routesDown = st.routes.filter((r) => r.ok === false);
    const routesBlocked = st.routes.filter((r) => r.blocked);
    const updates = containers.filter((c) => c.update);
    const lanNew = newLanDevices(st.lan);
    const ailing = st.health.filter((i) => i.level !== "ok");
    const filling = fillingUp(st);

    // tab title: what needs you, at a glance from another tab
    document.title = waiting.length ? `(${waiting.length}) ${t("title")}` : `${t("title")} · ${t("subtitle")}`;

    // each tab: its badges, [count, tone]
    const tabs: [Tab, string, [number, string][]][] = [
      ["fleet", t("tabFleet"), [[waiting.length, "gold"]]],
      ["systems", t("tabSystems"), [[down.length + stopped.length, "bad"], [ailing.length + filling.length, "warn"]]],
      ["threats", t("tabThreats"), [[fixable.length + critAlerts.length, "bad"], [warnAlerts.length + waitingFix.length, "warn"]]],
      ["routes", t("tabRoutes"), [[routesDown.length || routesBlocked.length, routesDown.length ? "bad" : "warn"]]],
      ["lan", t("tabLan"), [[lanNew.length, "warn"]]],
      ["log", t("tabLog"), []],
    ];
    fill(this.els.tabs, tabs
      .map(([id, label, badges]) => `<button role="tab" data-tab="${id}" aria-selected="${id === this.tab}" tabindex="${id === this.tab ? 0 : -1}" class="${id === this.tab ? "on" : ""}">${esc(label)}${badges.filter(([n]) => n).map(([n, tone]) => `<b class="${tone}">${n}</b>`).join("")}</button>`)
      .join(""));

    fill(this.els.sources, sourcesOn(st)
      .map((k) => {
        const v = st.sources[k];
        const bad = sourceStale(st, k);
        return `<button class="src ${bad ? "bad" : unasked(st, k) ? "wait" : "ok"}${this.source === k ? " on" : ""}" data-src="${k}" title="${esc(k)}${v.error ? `: ${esc(v.error)}` : ""}">${esc(sourceShort(k))}</button>`;
      })
      .join(""));

    // the priority strip: what needs doing, most urgent first
    const chips: string[] = [];
    const chip = (tone: string, text: string, go: string) => `<button class="chip ${tone}" data-go="${esc(go)}">${text}</button>`;
    if (waiting.length) {
      const names = waiting.map((s) => esc(s.name)).join(", ");
      chips.push(chip("gold", `<b>${waiting.length}</b> ${esc(t(waiting.length === 1 ? "needYou" : "needYouN"))}<span class="names">: ${names}</span>`, `fleet|s:${waiting[0].key}`));
    }
    if (down.length) chips.push(chip("bad", `<b>${down.length}</b> ${esc(t(down.length === 1 ? "hostsDown" : "hostsDownN"))}`, `systems|h:${down[0].id}`));
    if (routesDown.length) chips.push(chip("bad", `<b>${routesDown.length}</b> ${esc(t(routesDown.length === 1 ? "sitesDown" : "sitesDownN"))}`, `routes|r:${routesDown[0].url}`));
    if (critAlerts.length) chips.push(chip("bad", `<b>${critAlerts.length}</b> ${esc(t(critAlerts.length === 1 ? "critAlert" : "critAlerts"))}`, `threats|a:${critAlerts[0].host ?? ""}`));
    if (warnAlerts.length) chips.push(chip("warn", `<b>${warnAlerts.length}</b> ${esc(t(warnAlerts.length === 1 ? "warnAlert" : "warnAlerts"))}`, `threats|a:${warnAlerts[0].host ?? ""}`));
    for (const h of hosts) if (!isDown(h) && h.containersStale !== null) chips.push(chip("warn", `<b>${esc(h.id)}</b>: ${esc(t("noContainerData"))}`, `systems|h:${h.id}`));
    for (const h of hosts) if (h.tunnelStale !== null) chips.push(chip("warn", `<b>${esc(h.id)}</b>: ${esc(t("noTunnelData"))}`, `systems|h:${h.id}`));
    if (stopped.length) chips.push(chip("warn", `<b>${stopped.length}</b> ${esc(t("stoppedShort"))}`, "systems|#stopped"));
    if (fixable.length) chips.push(chip("bad", `<b>${fixable.length}</b> ${esc(t("fixableCves"))}`, "threats|#cves"));
    if (ailing.length) chips.push(chip(ailing[0].level === "bad" ? "bad" : "warn", `<b>${ailing.length}</b> ${esc(t("hChip"))}`, "systems|#health"));
    for (const f of filling) chips.push(chip("warn", `<b>${esc(f.host)}</b>: ${esc(t("diskSoon").replace("{d}", String(f.days)))}`, `systems|h:${f.host}`));
    const pulls = pullsChip(st);
    if (pulls) chips.push(chip("warn", pulls, "fleet|#pulls"));
    for (const q of lowQuotaTexts(st)) chips.push(chip("warn", esc(q.title), "fleet|#quotas"));
    const forgotten = worktreesChip(st);
    if (forgotten) chips.push(chip("warn", forgotten, "systems|#worktrees"));
    if (routesBlocked.length) chips.push(chip("warn", `⛔ ${esc(t("sitesBlocked"))}`, "routes|"));
    if (updates.length) chips.push(chip("upd", `<b>${updates.length}</b> ${esc(t("updatesShort"))}`, "systems|#updates"));
    if (lanNew.length) chips.push(chip("warn", `<b>${lanNew.length}</b> ${esc(t(lanNew.length === 1 ? "lanNewChip" : "lanNewChipN"))}`, `lan|l:${lanNew[0].mac}`));
    // what does not answer cannot be said to be fine
    for (const k of failingSources(st)) chips.push(chip("warn", `<b>${esc(sourceName(k))}</b>: ${esc(t("stale"))}`, `${SOURCE_TAB[k]}|#sources`));
    const tip = nextJobText(st);
    fill(this.els.strip, (chips.length ? chips.join("") : allAsked(st) && !waitingFix.length ? `<span class="chip ok">✓ ${esc(t("allClear"))}</span>` : "") +
      (tip ? `<button class="chip tip" data-go="fleet|#quotas" title="${esc(tip.note)}">⛽ <b>${esc(tip.title)}</b><span class="names">: ${esc(tip.note)}</span></button>` : "") + this.digest.chip());
    this.digest.render();

    this.lists.render();
    const notice = this.sourceNotice(st);
    fill(this.els.body, notice +
      (this.tab === "fleet" ? this.fleetHtml(st)
      : this.tab === "systems" ? this.systemsHtml(st, stopped, updates)
      : this.tab === "threats" ? this.threatsHtml(st)
      : this.tab === "routes" ? this.routesHtml(st)
      : this.tab === "lan" ? this.lanHtml(st)
      : this.logHtml(st)));
    this.markSelected();

    // the ticker: a session that needs you stays pinned there
    if (waiting.length) {
      const s = waiting[0];
      this.els.ticker.className = "ticker needs";
      fill(this.els.ticker, `<span class="pulse">!</span> «${esc(s.name)}» ${esc(t("needYou"))}${s.message ? `: ${esc(s.message)}` : ""} <em>${esc(ago(s.stateSince))}</em>`);
    } else {
      const latest = st.events[0];
      this.els.ticker.className = "ticker";
      fill(this.els.ticker, latest
        ? `<span class="pulse">▶</span> ${esc(tEvent(latest.kind, latest.subject, latest.host, latest.detail, latest.level))} <em>${esc(ago(latest.at))}</em>`
        : `<span class="pulse">▶</span> ${esc(t("quiet"))}`);
    }
    this.renderDetail();
  }

  private renderSignal(): void {
    const el = this.els.signal;
    const stale = this.link.stale;
    el.hidden = !stale;
    document.body.classList.toggle("stale", stale);
    if (!stale) return;
    const at = this.link.lastMessageAt;
    el.innerHTML = `<b>${esc(t("noSignal"))}</b>${at ? ` · ${esc(t("dataFrom"))} ${esc(ago(at))}` : ""} · ${esc(t("reconnecting"))}`;
  }

  /** A note at the top of the tab when the source behind it is not answering. */
  private sourceNotice(st: HoloState): string {
    const per: Record<Tab, SourceKey[]> = {
      fleet: ["sessions", "github", "quotas"],
      systems: ["prometheus"],
      threats: ["prometheus", "grafana"],
      routes: ["routes"],
      lan: ["lan"],
      log: [],
    };
    const keys = new Set(per[this.tab].filter((k) => sourceStale(st, k)));
    if (this.source) keys.add(this.source);
    return [...keys]
      .map((k) => {
        const v = st.sources[k];
        const bad = sourceStale(st, k);
        return `<p class="notice ${bad ? "bad" : "ok"}"><b>${esc(sourceName(k))}</b> ${bad ? esc(sourceNote(k)) : unasked(st, k) ? "…" : "✓"}${v.at ? ` <em>${esc(ago(v.at))}</em>` : ""}${v.error ? `<small>${esc(v.error)}</small>` : ""}</p>`;
      })
      .join("");
  }

  private markSelected(): void {
    const key = this.selected ? pickKey(this.selected) : null;
    for (const el of this.els.body.querySelectorAll<HTMLElement>("[data-pick]")) {
      const on = el.dataset.pick === key;
      el.classList.toggle("selected", on);
      if (on) el.setAttribute("aria-current", "true");
      else el.removeAttribute("aria-current");
    }
  }

  // --- editing ------------------------------------------------------------------

  /** The "Edit" button of a card, or its form while it is being edited. */
  private editBlock(p: Pick, form: () => string): string {
    const key = pickKey(p);
    if (this.editKey === key && this.draft) return form();
    if (!canEdit()) return "";
    return `<div class="f-open"><button class="btn" data-edit="${esc(key)}">✎ ${esc(t("edit"))}</button></div>`;
  }

  private startEditing(key: string): void {
    if (!this.state) return;
    this.draft = structuredClone(this.state.settings);
    this.draftBase = JSON.stringify(this.draft);
    this.editKey = key;
    this.renderDetail(true);
    this.els.detail.querySelector<HTMLElement>("[data-form] input, [data-form] select")?.focus();
  }

  /** Before showing something else: closes the form of the card, asking first if it has changes. False = stay. */
  private leaveForm(next: Pick | null): boolean {
    if (!this.editKey || (next && pickKey(next) === this.editKey)) return true;
    if (this.draft && JSON.stringify(this.draft) !== this.draftBase && !confirm(t("discardConfirm"))) return false;
    this.editKey = null;
    if (!this.settingsOpen) this.draft = null;
    return true;
  }

  private stopEditing(): void {
    this.editKey = null;
    if (!this.settingsOpen) this.draft = null;
    this.renderDetail(true);
  }

  openSettings(open: boolean): void {
    if (open && isPocket()) this.nav.open("settings");
    else if (!open) this.leave("settings", () => this.toggleSettings(false));
    else this.toggleSettings(true);
  }

  private toggleSettings(open: boolean): void {
    const dlg = document.querySelector<HTMLElement>(".settings-dlg")!;
    this.settingsOpen = open;
    dlg.hidden = !open;
    if (open && this.state) {
      this.lastFocus = document.activeElement as HTMLElement | null;
      this.draft = structuredClone(this.state.settings);
      this.renderSettings();
      void this.accountView.load();
      dlg.querySelector<HTMLElement>(".close")?.focus();
    } else {
      if (!this.editKey) this.draft = null;
      this.lastFocus?.focus();
    }
  }

  private renderSettings(): void {
    const dlg = document.querySelector<HTMLElement>(".settings-dlg")!;
    if (!this.draft) return;
    dlg.querySelector("h2")!.textContent = t("settingsTitle");
    const body = dlg.querySelector<HTMLElement>(".settings-body")!;
    const card = dlg.querySelector<HTMLElement>(".legend-card")!;
    const top = card.scrollTop;
    // keep the machines that were open, open
    const openHosts = new Set([...body.querySelectorAll<HTMLDetailsElement>("details.f-host[open] summary b")].map((b) => b.textContent ?? ""));
    body.innerHTML = `<p class="phone-only"><button class="btn" data-lang>${esc(t("lang"))}</button> <button class="btn" data-legend>? ${esc(t("legend"))}</button></p>${this.accountView.html()}${canEdit() ? settingsHtml(this.draft) : ""}`;
    for (const d of body.querySelectorAll<HTMLDetailsElement>("details.f-host")) if (openHosts.has(d.querySelector("summary b")?.textContent ?? "")) d.open = true;
    card.scrollTop = top;
  }

  /** Where the draft is shown: the settings window, or the card being edited. */
  private redrawDraft(): void {
    if (this.settingsOpen) this.renderSettings();
    else this.renderDetail(true);
  }

  private async saveDraft(form: HTMLElement): Promise<void> {
    if (!this.draft) return;
    const status = form.querySelector<HTMLElement>(".f-status");
    if (status) {
      status.className = "f-status";
      status.textContent = t("saving");
    }
    const result = await putSettings(this.draft);
    if (result.ok) {
      this.cb.onSettingsSaved(result.settings);
      if (this.settingsOpen && form.closest(".settings-dlg")) this.openSettings(false);
      else this.stopEditing();
      return;
    }
    if (status) {
      status.className = "f-status bad";
      status.innerHTML = result.conflict
        ? `${esc(t("conflict"))} <button class="btn" data-reload-draft>${esc(t("reloadDraft"))}</button>`
        : `${esc(t("saveError"))}: ${esc(result.error)}`;
    }
  }

  private bindEditor(root: HTMLElement): void {
    const onField = (e: Event) => {
      const el = e.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
      const path = el.dataset?.path;
      if (!path || !this.draft) return;
      setPath(this.draft, path, el.value);
      const place = path.match(/^hosts\|(\d+)\|place$/);
      if (place) {
        settlePlaces(this.draft, Number(place[1]));
        if (this.settingsOpen) this.renderSettings();
      }
    };
    root.addEventListener("input", onField);
    root.addEventListener("change", onField);
    root.addEventListener("click", (e) => {
      const target = e.target as HTMLElement;
      const form = target.closest<HTMLElement>("[data-form]");
      const edit = target.closest<HTMLElement>("[data-edit]");
      if (edit) return this.startEditing(edit.dataset.edit!);
      if (target.closest("[data-open-settings]")) return this.openSettings(true);
      if (!form || !this.draft) return;
      if (target.closest("[data-save]")) void this.saveDraft(form);
      else if (target.closest("[data-cancel]")) {
        if (form.closest(".settings-dlg")) this.openSettings(false);
        else this.stopEditing();
      } else if (target.closest("[data-reload-draft]") && this.state) {
        this.draft = structuredClone(this.state.settings);
        this.draftBase = JSON.stringify(this.draft);
        this.redrawDraft();
      } else if (target.closest("[data-forget]")) {
        delete this.draft.lanLabels[target.closest<HTMLElement>("[data-forget]")!.dataset.forget!];
        void this.saveDraft(form);
      } else if (target.closest("[data-delete-host]")) {
        if (!confirm(t("deleteConfirm"))) return;
        deleteHost(this.draft, target.closest<HTMLElement>("[data-delete-host]")!.dataset.deleteHost!);
        if (this.settingsOpen) this.renderSettings();
        else {
          void this.saveDraft(form);
          this.editKey = null; // on its way to the server: nothing to ask about
          this.choose(null);
        }
      } else if (target.closest("[data-add-host]")) {
        const input = form.querySelector<HTMLInputElement>("[data-new-host]")!;
        const id = input.value.trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id) || this.draft.hosts.some((h) => h.id === id)) {
          input.setCustomValidity(t("newHostId"));
          input.reportValidity();
          return;
        }
        this.draft.hosts.push(newHost(id));
        this.renderSettings();
        const added = [...document.querySelectorAll<HTMLDetailsElement>(".settings-dlg details.f-host")].at(-1);
        if (added) added.open = true;
      } else if (target.closest("[data-add]")) {
        addRow(this.draft, target.closest<HTMLElement>("[data-add]")!.dataset.add!);
        this.renderSettings();
      } else if (target.closest("[data-remove]")) {
        removeRow(this.draft, target.closest<HTMLElement>("[data-remove]")!.dataset.remove!);
        this.renderSettings();
      }
    });
  }

  // --- lists -------------------------------------------------------------------

  /** A focusable row that selects `pick`. */
  /** `key`: the one its row has in the console, when it is not its pick. */
  private row(pick: string, inner: string, cls = "", key = ""): string {
    return `<li class="row ${cls}"${key ? ` data-key="${esc(key)}"` : ""} data-pick="${esc(pick)}" tabindex="0" role="button">${inner}</li>`;
  }

  private rcTag(s: Session): string {
    return `<span class="rc ${s.rc === true ? "on" : s.rc === false ? "off" : "unk"}" title="${esc(s.rc === true ? t("rc") : s.rc === false ? t("noRc") : t("rcUnknown"))}">RC</span>`;
  }

  private sessionRow(s: Session): string {
    return this.row(
      `s:${s.key}`,
      `<i class="state ${s.state}"></i>
      <div class="grow"><strong>${esc(s.name)}</strong>
        <small>${esc(s.project)} · ${esc(s.host)} · ${esc(tSessionState(s.state))} ${esc(ago(s.stateSince))}</small>
        ${s.state === "waiting" && s.message ? `<small class="warn">${esc(s.message)}</small>` : ""}${s.pr ? `<small>PR ${this.prHtml(s)}</small>` : ""}</div>
      ${this.rcTag(s)}`,
    );
  }

  private fleetHtml(st: HoloState): string {
    if (!st.sessions.length) return `<p class="empty">${esc(t("noSessions"))}</p>${quotasHtml(st)}${pullsHtml(st)}`;
    const list = [...st.sessions].sort((a, b) => SESSION_ORDER[a.state] - SESSION_ORDER[b.state] || (b.stateSince ?? 0) - (a.stateSince ?? 0));
    const rc = st.sessions.filter((s) => s.rc).length;
    return `<p class="summary">${st.sessions.length} ${esc(t("rebels").toLowerCase())} · <span class="rc on">RC</span> ${rc} · <span class="rc off">RC</span> ${st.sessions.filter((s) => s.rc === false).length}</p>
      <ul class="list">${list.map((s) => this.sessionRow(s)).join("")}</ul>${quotasHtml(st)}${pullsHtml(st)}`;
  }

  private bars(h: HostState): string {
    const bar = (label: string, v: number | null, normal: number | null = null) =>
      v === null ? "" : `<div class="bar"><span>${esc(label)}</span><i style="--v:${Math.min(1, v)}" class="${gaugeLevel(v, normal)}"></i><em>${pct(v)}</em></div>`;
    return bar(t("cpu"), h.cpu) + bar(t("ram"), h.mem, memNormal(this.state, h.id)) + bar(t("disk"), h.disk) + (h.gpu ? bar(t("gpu"), h.gpu.load) : "");
  }

  /** "full in ~49 days · 0.35 GiB a day", when the disk is filling up. */
  private forecast(id: string): string {
    const tr = trendOf(id);
    if (!tr) return "";
    const f = tr.forecast;
    const note = forecastNote(tr);
    if (!f) return tr.forecastAt === null ? `<small>◔ ${esc(note)}</small>` : "";
    return `<small class="${f.days < 30 ? "warn-text" : ""}">◔ ${esc(t("diskSoon").replace("{d}", String(f.days)))} · ${esc(f.mount)} · ${esc(t("diskPace").replace("{g}", String(f.gibPerDay)))}${note ? ` · ${esc(note)}` : ""}</small>`;
  }

  private charts(id: string): string {
    const tr = trendOf(id);
    if (!tr) return "";
    const html = sparkline(tr.cpu, t("cpu")) + sparkline(tr.mem, t("ram"), "var(--ok)") + sparkline(tr.disk, t("disk"), "var(--gold)");
    return html ? `<h3>${esc(t("last24"))}</h3>${html}${this.forecast(id)}` : "";
  }

  private healthRow(i: HealthItem): string {
    const inner = `<i class="state ${i.level === "ok" ? "ok" : i.level === "bad" ? "crit" : "high"}"></i><div class="grow"><strong>${esc(i.subject)}</strong><small>${esc(healthKind(i))} · ${esc(healthText(i))}</small></div>`;
    return i.host ? this.row(`h:${i.host}`, inner, "", `health:${i.id}`) : `<li class="row plain" data-key="${esc(`health:${i.id}`)}">${inner}</li>`;
  }

  /** What is wrong in sight, the rest folded. */
  healthHtml(items: HealthItem[]): string {
    if (!items.length) return "";
    const bad = items.filter((i) => i.level !== "ok");
    const ok = items.filter((i) => i.level === "ok");
    return `<h3 class="${bad.length ? "warn-text" : ""}" data-section="health">${esc(t("hTitle"))}${bad.length ? ` · ${bad.length}` : ""}</h3>
      ${bad.length ? `<ul class="list compact">${bad.map((i) => this.healthRow(i)).join("")}</ul>` : ""}
      ${ok.length ? `<details class="h-ok" ${this.healthOpen ? "open" : ""}><summary>✓ ${ok.length} ${esc(t("hAllOk"))}</summary><ul class="list compact">${ok.map((i) => this.healthRow(i)).join("")}</ul></details>` : ""}`;
  }
  private healthOpen = false;

  /** "#12 owner/repo · merged · checks green". */
  prHtml(s: Session): string | null {
    const p = s.pr;
    if (!p) return null;
    const state = p.state ? t(({ open: "prOpen", draft: "prDraft", merged: "prMerged", closed: "prClosed" } as const)[p.state]) : "";
    const checks = p.checks && p.state !== "merged" ? t(({ ok: "checksOk", fail: "checksFail", pending: "checksPending" } as const)[p.checks]) : "";
    return `<a href="${esc(p.url)}" target="_blank" rel="noreferrer">#${p.number} ${esc(p.repo)}</a>${state ? ` · <span class="pr-${p.state}">${esc(state)}</span>` : ""}${checks ? ` · <span class="${p.checks === "fail" ? "bad-text" : p.checks === "ok" ? "pr-ok" : ""}">${esc(checks)}</span>` : ""}`;
  }

  taskButton(text: string, task: JobTask): string {
    const label = t("copyTask");
    return `<div class="f-open"><button class="btn" data-copy="${esc(text)}" data-label="${esc(label)}" title="${esc(t("copyTaskHint"))}">${esc(label)}</button>${canLaunch() ? ` <button class="btn primary" data-job="${esc(JSON.stringify(task))}">${esc(t("jobTitle"))}</button>` : ""}</div>`;
  }

  private containerRow(c: Container, sub: string, extra = ""): string {
    return this.row(`c:${c.host}/${c.name}`, `<i class="fac" style="--c:${factionColor(c.faction)}"></i><div class="grow"><strong>${esc(c.name)}</strong><small>${sub}</small></div>${extra}`);
  }

  private hostProblems(h: HostState): number {
    return (isDown(h) ? 100 : 0) + h.containers.filter(isStopped).length * 10 + h.alerts.filter(firingAt("critical")).length * 8 + h.alerts.filter(firingAt("warning")).length * 3 + h.containers.filter(fixUrgent).length;
  }

  private systemsHtml(st: HoloState, stopped: Container[], updates: Container[]): string {
    if (!st.settings.hosts.length) return `<p class="empty">${esc(t("noHostsYet"))}</p><p class="f-open"><button class="btn" data-open-settings>⚙ ${esc(t("settingsTitle"))}</button></p>`;
    const hosts = [...st.hosts].sort((a, b) => this.hostProblems(b) - this.hostProblems(a));
    const stoppedHtml = stopped.length
      ? `<h3 class="bad-text" data-section="stopped">${esc(t("stopped"))} · ${stopped.length}</h3><ul class="list">${stopped
          .map((c) => this.containerRow(c, `${esc(c.host)} · ${esc(c.image)}:${esc(c.tag)}`, `<span class="pill bad">${esc(t(statusKey(c.status)))}</span>`))
          .join("")}</ul>`
      : "";
    const cards = `<h3>${esc(t("tabSystems"))}</h3><ul class="cards">${hosts
      .map((h) => {
        const counts = FACTIONS.map((f) => [f, h.containers.filter((c) => c.faction === f).length] as const).filter(([, n]) => n);
        const ups = h.containers.filter((c) => c.update).length;
        const halted = h.containers.filter(isStopped).length;
        return `<li class="card ${isDown(h) ? "down" : ""}" data-pick="h:${esc(h.id)}" tabindex="0" role="button">
          <div class="card-head"><strong>${esc(h.id)}</strong><span class="pill ${isDown(h) ? "bad" : h.up ? "ok" : "unk"}">${esc(isDown(h) ? t("down") : h.up ? t("up") : t("unknown"))}</span></div>
          <small>${esc(tHostRole(h.id))}</small>
          ${this.bars(h)}${this.forecast(h.id)}
          ${staleText(h) ? `<small class="warn-text">${esc(staleText(h))}</small>` : ""}
          ${counts.length ? `<div class="chips">${counts.map(([f, n]) => `<span style="--c:${factionColor(f)}">${esc(tFaction(f))} ${n}</span>`).join("")}</div>` : ""}
          <small>${[
            h.uptimeS !== null ? `${esc(t("uptime"))} ${esc(duration(h.uptimeS))}` : "",
            halted ? `<span class="warn-text">${halted} ${esc(t("stoppedShort"))}</span>` : "",
            ups ? `<span class="upd">▲ ${ups}</span>` : "",
            h.alerts.some(firingAt("critical")) ? `<span class="bad-text">⚠ ${h.alerts.filter(firingAt("critical")).length} ${esc(t("levelCritical"))}</span>` : "",
            h.alerts.some(firingAt("warning")) ? `<span class="warn-text">⚠ ${h.alerts.filter(firingAt("warning")).length} ${esc(t("levelWarning"))}</span>` : "",
            h.tunnelConnections !== null ? `<span class="${h.tunnelConnections ? "" : "bad-text"}">☍ ${esc(t("tunnel"))} ×${h.tunnelConnections}</span>` : "",
          ].filter(Boolean).join(" · ")}</small>
        </li>`;
      })
      .join("")}</ul>`;
    const byHost = new Map<string, Container[]>();
    for (const c of updates) byHost.set(c.host, [...(byHost.get(c.host) ?? []), c]);
    const kindRank = (k: string) => (k === "major" ? 0 : k === "minor" ? 1 : k === "patch" ? 2 : 3);
    const updatesHtml = updates.length
      ? `<h3 class="upd" data-section="updates">▲ ${esc(t("updates"))} · ${updates.length}</h3>${this.taskButton(updatesTask(updates), { kind: "updates" })}${[...byHost]
          .map(([host, list]) => `<h4>${esc(host)}</h4><ul class="list compact">${list
            .sort((a, b) => kindRank(a.update!.kind) - kindRank(b.update!.kind))
            .map((c) => this.containerRow(c, `${esc(c.tag)} → ${esc(c.update!.tag)}`, `<span class="kind k-${esc(c.update!.kind)}">${esc(updateKind(c.update!.kind))}</span>`))
            .join("")}</ul>`)
          .join("")}`
      : "";
    return stoppedHtml + this.healthHtml(st.health) + cards + updatesHtml + worktreesHtml(st);
  }

  alertRow(a: Alert): string {
    const dot = a.level === "critical" ? "crit" : a.level === "warning" ? "high" : "info";
    const inner = `<i class="state ${dot}${firing(a) ? "" : " pending"}"></i>
      <div class="grow"><strong>${esc(a.name)}</strong><small>${[a.host, firing(a) ? null : t("pending"), a.summary, a.since ? ago(Date.parse(a.since)) : null].filter(Boolean).map((x) => esc(x!)).join(" · ")}</small></div>
      <span class="lvl lvl-${a.level}">${esc(tLevel(a.level))}</span>${snoozeAlert(a)}`;
    return this.row(`a:${a.host ?? ""}`, inner, "", `alert:${a.id}`);
  }

  private vulnRow(c: Container): string {
    const v = c.vulns!;
    return this.row(
      `c:${c.host}/${c.name}`,
      `<i class="state ${fixUrgent(c) ? "crit" : "high"}"></i>
      <div class="grow"><strong>${esc(c.name)}</strong><small>${esc(c.host)} · ${esc(c.image)}:${esc(c.tag)}</small>
      <small class="sev-text">${esc(worstText(c))}</small>
      ${fixAction(c) ? `<small class="wrap ${fixUrgent(c) ? "bad-text" : "warn-text"}">${esc(fixText(c))}</small>` : ""}</div>`,
    );
  }

  /** Alerts that belong to no machine, in a group of their own. */
  strayHtml(st: HoloState): string {
    const list = [...st.strayAlerts].sort(byUrgency);
    return list.length ? `<h3>${esc(t("stray"))} · ${list.length}</h3><ul class="list">${list.map((a) => this.alertRow(a)).join("")}</ul>` : "";
  }

  private threatsHtml(st: HoloState): string {
    const vuln = st.hosts
      .flatMap((h) => h.containers)
      .filter((c) => (c.vulns?.critical ?? 0) > 0 || fixAction(c))
      .sort((a, b) => Number(fixUrgent(b)) - Number(fixUrgent(a)) || (b.vulns!.fixableCritical - a.vulns!.fixableCritical) || (b.vulns!.critical - a.vulns!.critical) || (b.vulns!.fixableHigh - a.vulns!.fixableHigh));
    const alerts = st.hosts.flatMap((h) => h.alerts).sort(byUrgency);
    const later = snoozedHtml(st.snoozed);
    if (!vuln.length && !alerts.length && !st.strayAlerts.length) return `<p class="empty">${esc(t("noThreats"))}</p>${later}`;
    const section = (level: Alert["level"], title: string, cls: string) => {
      const list = alerts.filter((a) => a.level === level);
      return list.length ? `<h3 class="${cls}">${esc(title)} · ${list.length}</h3><ul class="list">${list.map((a) => this.alertRow(a)).join("")}</ul>` : "";
    };
    return `${section("critical", `${t("sithLord")} · ${t("critAlertsTitle")}`, "bad-text")}
      ${section("warning", `${t("sithInquisitor")} · ${t("warnAlertsTitle")}`, "warn-text")}
      ${section("info", t("infoAlertsTitle"), "")}
      ${this.strayHtml(st)}
      ${later}
      ${vuln.length ? `<h3 data-section="cves">${esc(t("sithFighters"))} · ${esc(t("vulns"))}</h3><ul class="list">${vuln.map((c) => this.vulnRow(c)).join("")}</ul>` : ""}`;
  }

  private routeRow(r: Route): string {
    const label = r.ok ? t("routeUp") : r.blocked ? t("routeBlocked") : t("routeDown");
    return this.row(
      `r:${r.url}`,
      `<i class="state ${r.ok ? "ok" : r.blocked ? "high" : "crit"}"></i>
      <div class="grow"><strong>${esc(shortUrl(r.url))}</strong><small>${esc(r.host)} · ${esc(label)} · ${r.status ?? esc(r.error ?? "")}${r.ms !== null ? ` · ${r.ms} ms` : ""}</small></div>`,
    );
  }

  private routesHtml(st: HoloState): string {
    const blocked = st.routes.some((r) => r.blocked);
    const order = (r: Route) => (r.ok === false ? 0 : r.blocked ? 1 : 2);
    return `<p class="f-open"><button class="btn" data-open-settings>⚙ ${esc(t("sRoutes"))}</button></p>
      ${blocked ? `<p class="blockade">⛔ ${esc(t("blockade"))}<small>${esc(t("blockadeHint"))}</small></p>` : ""}
      <ul class="list">${[...st.routes].sort((a, b) => order(a) - order(b)).map((r) => this.routeRow(r)).join("")}</ul>`;
  }

  private lanRow(d: LanDevice, fresh: boolean): string {
    const what = tWhat(d.what, d.brand);
    const name = lanName(d);
    const web = lanTitles(d).slice(0, 3).join(" · ");
    return this.row(
      `l:${d.mac}`,
      `<i class="state ${d.online ? "ok" : "off"}"></i>
      <div class="grow"><strong>${esc(name)}</strong>${fresh ? ` <span class="pill warn">${esc(t("lanNew"))}</span>` : ""}
        <small>${name === what ? "" : `${esc(what)} · `}${esc(d.ip)}${d.model ? ` · ${esc(d.model)}` : ""}${d.online ? "" : ` · ${esc(ago(d.lastSeen))}`}</small>
        ${web ? `<small class="dim">${esc(web)}</small>` : ""}</div>`,
      d.online ? "" : "dim",
    );
  }

  private lanHtml(st: HoloState): string {
    if (!st.lan.length) return `<p class="empty">${esc(t(st.sources.lan.off ? "lanOff" : "lanNoDevices"))}</p>`;
    const fresh = new Set(newLanDevices(st.lan, 7 * 86400_000).map((d) => d.mac));
    const online = st.lan.filter((d) => d.online);
    const offline = st.lan.filter((d) => !d.online).sort((a, b) => b.lastSeen - a.lastSeen);
    const groups = LAN_KIND_ORDER.map((k) => [k, online.filter((d) => d.kind === k)] as const).filter(([, list]) => list.length);
    return `<p class="summary">${online.length} ${esc(t("lanSummary"))}${st.sources.lan.at ? ` · ${esc(t("lanScanned").toLowerCase())} ${esc(ago(st.sources.lan.at))}` : ""}</p>
      ${groups.map(([k, list]) => `<h4>${esc(tLanKind(k))} · ${list.length}</h4><ul class="list compact">${list.map((d) => this.lanRow(d, fresh.has(d.mac))).join("")}</ul>`).join("")}
      ${offline.length ? `<h3>${esc(t("lanOffline"))} · ${offline.length}</h3><ul class="list compact">${offline.map((d) => this.lanRow(d, fresh.has(d.mac))).join("")}</ul>` : ""}`;
  }

  private logHtml(st: HoloState): string {
    const filters: [LogFilter, string][] = [["all", t("logAll")], ["sessions", t("logSessions")], ["droids", t("logDroids")], ["web", t("logWeb")]];
    const events = st.events.filter((e) => this.logFilter === "all" || eventGroup(e) === this.logFilter);
    const fmt = (at: number) => new Date(at).toLocaleString(getLang(), { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return `<div class="filters" role="group">${filters
      .map(([id, label]) => `<button class="chip ${this.logFilter === id ? "on" : ""}" data-filter="${id}" aria-pressed="${this.logFilter === id}">${esc(label)}</button>`)
      .join("")}</div>
      <ul class="log">${foldEvents(events)
        .map(({ e, n, from, also }) => {
          const pick = eventPick(e, st);
          const tone = e.kind === "alert_firing" ? (e.level === "critical" ? "bad-text" : e.level === "info" ? "" : "warn-text") : "";
          const text = `<em>${esc(fmt(e.at))}</em> <span class="${tone}">${esc(tEvent(e.kind, e.subject, e.host, e.detail, e.level))}</span>${also.length ? ` <span class="times" title="${esc([...new Set(also)].join(", "))}">+${also.length}</span><small class="phone-only">${esc([...new Set(also)].join(", "))}</small>` : n > 1 ? ` <span class="times">×${n} · ${esc(duration((e.at - from) / 1000))}</span>` : ""}`;
          const key = `data-key="${esc(eventKey(e))}"`;
          return pick ? `<li ${key} data-pick="${esc(pick)}" tabindex="0" role="button" class="link">${text}</li>` : `<li ${key}>${text}</li>`;
        })
        .join("")}</ul>`;
  }

  // --- detail & tooltip --------------------------------------------------------

  private renderDetail(force = false): void {
    const d = this.els.detail;
    const st = this.state;
    document.body.classList.toggle("cx-card", this.cardKey !== null);
    this.els.panel.querySelector(".pk-bar strong")!.textContent = this.pageTitle();
    if (this.plain && st) {
      d.hidden = false;
      const own = `${this.closeButton()}${this.plain.html}`;
      if (own !== this.lastDetail) swap(d, own);
      this.lastDetail = own;
      return;
    }
    if (!this.selected || !st) {
      // a page about something that is gone says so instead of staying blank
      const lost = Boolean(st && this.under && !/^(list|view):/.test(this.under));
      d.hidden = !lost;
      d.innerHTML = lost ? `<p class="empty">${esc(t("searchNone"))}</p>` : "";
      this.lastDetail = "";
      return;
    }
    // a form being filled in is not redrawn under your fingers by a refresh
    if (!force && d.querySelector(this.editKey ? "[data-form], [data-vexform]" : "[data-vexform]")) return;
    d.hidden = false;
    const html = `${this.closeButton()}${this.detailHtml(this.selected, st)}`;
    if (!force && html === this.lastDetail) return;
    this.lastDetail = html;
    swap(d, html);
  }
  private lastDetail = "";
  private closeButton = () => `<button class="close" title="${esc(t("close"))}" aria-label="${esc(t("close"))}">✕</button>`;

  private pageTitle(): string {
    const view = parseView(this.under);
    if (view) return viewTitle(view.id);
    if (this.under?.startsWith("list:")) return { fleet: t("sessions"), systems: t("textMachines"), threats: t("textVulns"), routes: t("textSites"), lan: t("textLan"), log: t("textLog") }[this.tab];
    return this.selected?.type === "container" ? this.selected.container.host : "";
  }

  /** A machine on a phone: its room, what is wrong, then what runs there with the problems first. */
  private pocketHost(h: HostState, st: HoloState): string {
    const place = st.settings.hosts.find((x) => x.id === h.id)?.place ?? null;
    const seen = st.lan.some((d) => d.online && d.host === h.id);
    const issues = hostIssues(h, st).filter((i) => i.tone !== "upd");
    const sessions = st.sessions.filter((s) => s.host === h.id).sort((a, b) => SESSION_ORDER[a.state] - SESSION_ORDER[b.state] || (b.stateSince ?? 0) - (a.stateSince ?? 0));
    const routes = st.routes.filter((r) => r.host === h.id);
    const row = (c: Container) => {
      const wrong = containerIssues(c);
      const sub = wrong.length ? wrong.map((i) => `<span class="pk-${i.tone}">${esc(i.text)}</span>`).join(" · ") : `${esc(c.image)}:${esc(c.tag)}`;
      return this.row(`c:${c.host}/${c.name}`, `<img class="pk-unit${isStopped(c) ? " off" : ""}" src="${spriteUrl(c.faction)}" alt=""><div class="grow"><strong>${esc(c.name)}</strong><small>${sub}</small></div>`);
    };
    const look = h.containers.filter((c) => containerIssues(c).length).sort((a, b) => Number(isStopped(b)) - Number(isStopped(a)) || Number(fixUrgent(b)) - Number(fixUrgent(a)) || (b.vulns?.fixableCritical ?? 0) - (a.vulns?.fixableCritical ?? 0));
    const calm = FACTIONS.map((f) => [f, h.containers.filter((c) => c.faction === f && !containerIssues(c).length)] as const).filter(([, l]) => l.length);
    const facts = [
      h.uptimeS !== null ? `${t("uptime")} ${duration(h.uptimeS)}` : "",
      h.gpu?.tempC != null ? `GPU ${h.gpu.tempC} °C` : "",
      h.tunnelConnections !== null ? `${t("tunnel")} ×${h.tunnelConnections}` : "",
    ].filter(Boolean).join(" · ");
    return `<div class="pk-hero${isDown(h) ? " off" : ""}"><img src="${heroUrl(place)}" alt="">
        <div><h2>${esc(h.id)}</h2><span class="pill ${isDown(h) ? "bad" : h.up ? "ok" : "unk"}">${esc(isDown(h) ? t("down") : h.up ? t("up") : seen ? t("onLan") : t("unknown"))}</span></div>
        <button class="prev" data-hop="-1" aria-label="${esc(t("pkPrev"))}">‹</button><button class="next" data-hop="1" aria-label="${esc(t("pkNext"))}">›</button></div>
      <p class="tag">${esc(tHostRole(h.id))}${facts ? `<br>${esc(facts)}` : ""}</p>
      ${this.bars(h)}
      ${issues.length ? `<ul class="pk-issues">${issues.map((i) => `<li class="pk-${i.tone}">${esc(i.text)}</li>`).join("")}</ul>` : ""}
      ${h.alerts.length ? `<h3>${esc(t("alerts"))}</h3><ul class="list">${[...h.alerts].sort(byUrgency).map((a) => this.alertRow(a)).join("")}</ul>` : ""}
      ${look.length ? `<h3>${esc(t("pkLook"))}</h3><ul class="list pk-look">${look.map(row).join("")}</ul>` : ""}
      ${sessions.length ? `<h3>${esc(t("sessions"))} · ${sessions.length}</h3><ul class="list pk-ses-rows">${sessions.slice(0, 3).map((s) => this.sessionRow(s)).join("")}</ul>${sessions.length > 3 ? `<p class="dim">+${sessions.length - 3} ${esc(t("more"))}</p>` : ""}` : ""}
      ${calm.length ? `<h3>${esc(t("containers"))} · ${h.containers.length}</h3>` : ""}
      ${calm.map(([f, list]) => `<h4 style="color:${factionColor(f)}">${esc(tFaction(f))}</h4><ul class="list">${list.map(row).join("")}</ul>`).join("")}
      ${this.charts(h.id)}
      ${this.healthHtml(st.health.filter((i) => i.host === h.id))}
      ${routes.length ? `<h3>${esc(t("textSites"))}</h3><ul class="list">${routes.map((r) => this.routeRow(r)).join("")}</ul>` : ""}`;
  }

  private kv(rows: [string, string | null | undefined][]): string {
    return `<dl>${rows.filter(([, v]) => v).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;
  }

  private detailHtml(p: Pick, st: HoloState): string {
    switch (p.type) {
      case "session": {
        const s = p.session;
        const resume = `claude --resume ${s.id}`;
        return `<h2>${esc(s.name)}</h2>
          <p class="tag ${s.state}">${esc(tSessionState(s.state))} · ${esc(ago(s.stateSince))}</p>
          ${s.state === "waiting" ? `<p class="needs"><b>${esc(t("needsYouNow"))}</b>${s.message ? `: ${esc(s.message)}` : ""}</p>` : ""}
          <div class="actions">
            <span class="cmd" title="${esc(t("resume"))}"><code>${s.host !== st.settings.localHost ? `${esc(s.host)}$ ` : ""}${esc(resume)}</code><button class="btn" data-copy="${esc(resume)}">${esc(t("copy"))}</button></span>
            ${s.rc ? `<a class="btn" href="${esc(s.rcUrl ?? "https://claude.ai/code")}" target="_blank" rel="noreferrer">${esc(t("openRc"))}</a>` : ""}
          </div>
          ${this.kv([
            [t("project"), esc(s.project)],
            ["Host", esc(s.host)],
            ["Remote Control", esc(s.rc === true ? t("rc") : s.rc === false ? t("noRc") : t("rcUnknown"))],
            [t("mission"), esc(s.mission)],
            [t("lastOrder"), esc(s.lastPrompt)],
            ["PR", this.prHtml(s)],
            [t("started"), esc(s.startedAt ? new Date(s.startedAt).toLocaleString(getLang(), { hourCycle: "h23" }) : null)],
            [t("version"), esc([s.kind, s.entrypoint, s.version].filter(Boolean).join(" · "))],
          ])}`;
      }
      case "container": {
        const c = p.container;
        const v = c.vulns;
        return `<h2>${esc(c.name)}</h2>
          <p class="tag" style="--c:${factionColor(c.faction)}">${esc(tFaction(c.faction))} · ${esc(tFactionRole(c.faction))}</p>
          ${c.process ? "" : this.editBlock(p, () => containerForm(this.draft!, c))}
          ${fixAction(c) ? `<p class="needs${fixUrgent(c) ? " bad" : ""}"><b>${esc(fixCount([c]))}</b>. ${esc(fixText(c))}.</p>` : ""}
          ${this.kv([
            ["Host", esc(c.host)],
            [t("status"), `<span class="${isStopped(c) ? "warn-text" : ""}">${esc(t(statusKey(c.status)))}</span>`],
            [t("image"), `${esc(c.image)}:<b>${esc(c.tag)}</b>`],
            ["Stack", esc(c.stack)],
            [t("update"), c.update ? `<span class="upd">▲ ${esc(c.update.tag)}</span> (${esc(updateKind(c.update.kind))})` : null],
            [t("vulns"), v ? esc(severityText(v)) : null],
          ])}
          ${isStopped(c) || c.update || fixAction(c) ? this.taskButton(containerTask(c), { kind: "container", host: c.host, name: c.name }) : ""}
          ${c.update ? `<div class="f-open">${snoozeUpdate(c)}</div>` : snoozedUpdate(st.snoozed, c)}
          ${this.vulns.html(c, Boolean(st.settings.vulnwatchUrl))}`;
      }
      case "host": {
        const h = st.hosts.find((x) => x.id === p.id);
        const sessions = st.sessions.filter((s) => s.host === p.id);
        const routes = st.routes.filter((r) => r.host === p.id);
        if (h && isPocket()) return this.pocketHost(h, st) + (st.settings.hosts.some((x) => x.id === p.id) ? this.editBlock(p, () => hostForm(this.draft!, p.id)) : "");
        return `<h2>${esc(p.id)}</h2><p class="tag">${esc(tHostRole(p.id))}</p>
          ${st.settings.hosts.some((x) => x.id === p.id) ? this.editBlock(p, () => hostForm(this.draft!, p.id)) : ""}
          ${h ? this.bars(h) : ""}
          ${this.kv([
            [t("status"), esc(h?.up === false ? t("down") : h?.up ? t("up") : st.lan.some((d) => d.online && d.host === p.id) ? t("onLan") : t("unknown"))],
            [t("uptime"), h?.uptimeS != null ? esc(duration(h.uptimeS)) : null],
            [t("gpu"), h?.gpu ? `${pct(h.gpu.load)} · ${h.gpu.tempC ?? "?"} °C` : null],
            [t("tunnel"), h?.tunnelConnections != null ? `×${h.tunnelConnections}` : null],
            [t("containers"), h?.containers.length ? String(h.containers.length) : null],
          ])}
          ${h && staleText(h) ? `<p class="needs">${esc(staleText(h))}</p>` : ""}
          ${this.charts(p.id)}
          ${this.healthHtml(st.health.filter((i) => i.host === p.id))}
          ${h?.alerts.length ? `<h3>${esc(t("alerts"))}</h3><ul class="list">${[...h.alerts].sort(byUrgency).map((a) => this.alertRow(a)).join("")}</ul>` : ""}
          ${sessions.length ? `<h3>${esc(t("rebels"))}</h3><ul class="list">${sessions.map((s) => this.sessionRow(s)).join("")}</ul>` : ""}
          ${routes.length ? `<h3>${esc(t("tabRoutes"))}</h3><ul class="list">${routes.map((r) => this.routeRow(r)).join("")}</ul>` : ""}
          ${h?.containers.length ? `<h3>${esc(t("containers"))}</h3><ul class="list compact">${[...h.containers]
            .sort((a, b) => Number(isStopped(b)) - Number(isStopped(a)))
            .map((c) => this.containerRow(c, `${esc(c.image)}:${esc(c.tag)}`, `${c.update ? "<span class=upd>▲</span>" : ""}${fixAction(c) ? `<b class="sev ${fixUrgent(c) ? "c" : "h"}" title="${esc(`${fixCount([c])}. ${fixText(c)}`)}">!</b>` : ""}${isStopped(c) ? `<span class="pill bad">${esc(t(statusKey(c.status)))}</span>` : ""}`))
            .join("")}</ul>` : ""}`;
      }
      case "route": {
        const r = p.route;
        return `<h2>${esc(shortUrl(r.url))}</h2>
          ${this.kv([
            ["Host", esc(r.host)],
            [t("status"), esc(r.ok ? t("routeUp") : r.blocked ? t("routeBlocked") : t("routeDown"))],
            ["HTTP", r.status !== null ? String(r.status) : esc(r.error)],
            ["ms", r.ms !== null ? String(r.ms) : null],
            ["", `<a href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(r.url)}</a>`],
          ])}${r.blocked ? `<p class="blockade"><small>${esc(t("blockadeHint"))}</small></p>` : ""}`;
      }
      case "alerts":
        return `<h2>${esc(t("alerts"))} · ${esc(p.host ?? t("stray"))}</h2>
          <ul class="list">${[...p.alerts].sort(byUrgency).map((a) => this.alertRow(a)).join("")}</ul>${p.host && p.alerts.some(firing) ? this.taskButton(alertTask(p.host, p.alerts.filter(firing)), { kind: "alert", host: p.host }) : ""}`;
      case "gate":
        return `<h2>${esc(t("gate"))}</h2>${this.routesHtml(st)}`;
      case "quotas":
        return quotasHtml(st) || `<p class="empty">${esc(sourceName("quotas"))}: ${esc(t("stale"))}</p>`; // phones only: see showQuotas
      case "lan":
        return lanDetailHtml(p.device, (k) => this.kv(k)) + this.editBlock(p, () => lanForm(this.draft!, p.device));
    }
  }

  private tooltipHtml(p: Pick): string {
    switch (p.type) {
      case "session": {
        const s = p.session;
        return `<strong>${esc(s.name)}</strong><small>${esc(s.project)} · ${esc(tSessionState(s.state))} · ${esc(s.rc === true ? t("rc") : s.rc === false ? t("noRc") : t("rcUnknown"))}</small>${s.state === "waiting" && s.message ? `<small class="warn">${esc(s.message)}</small>` : ""}${s.lastPrompt ? `<small class="dim">› ${esc(s.lastPrompt)}</small>` : ""}`;
      }
      case "container": {
        const c = p.container;
        return `<strong>${esc(c.name)}</strong><small>${esc(tFaction(c.faction))} · ${esc(t(statusKey(c.status)))}</small><small class="dim">${esc(c.image)}:${esc(c.tag)}${c.update ? ` ▲ ${esc(c.update.tag)}` : ""}</small>${c.vulns && (c.vulns.critical || c.vulns.high) ? `<small class="${fixWaiting(c) ? "warn-text" : "bad-text"}">${esc(severityText({ ...c.vulns, medium: 0, low: 0 }))}</small>` : ""}${fixAction(c) ? `<small class="${fixUrgent(c) ? "bad-text" : "warn-text"}">${esc(fixText(c))}</small>` : ""}`;
      }
      case "host":
        return `<strong>${esc(p.id)}</strong><small>${esc(tHostRole(p.id))}</small>`;
      case "route":
        return `<strong>${esc(shortUrl(p.route.url))}</strong><small>${esc(p.route.ok ? t("routeUp") : p.route.blocked ? t("routeBlocked") : t("routeDown"))}</small>`;
      case "alerts": {
        const critical = p.alerts.some((a) => a.level === "critical");
        return `<strong>${esc(p.host === null ? t("stray") : critical ? t("sithLord") : t("sithInquisitor"))} · ${esc(critical ? t("critAlertsTitle") : t("warnAlertsTitle"))}</strong>${p.alerts.map((a) => `<small class="${a.level === "critical" ? "bad-text" : "warn-text"}">${esc(a.name)}</small>`).join("")}`;
      }
      case "gate":
        return `<strong>${esc(t("gate"))}</strong>`;
      case "quotas":
        return `<strong>${esc(t("fuel"))}</strong>${fuelTexts(this.state!).map((f) => `<small class="${f.bad ? "warn-text" : ""}">${esc(f.text)}</small>`).join("")}`;
      case "lan":
        return `<strong>${esc(lanName(p.device))}</strong><small>${esc(tWhat(p.device.what, p.device.brand))} · ${esc(p.device.ip)}</small>`;
    }
  }
}

const fmtDate = (ms: number) => new Date(ms).toLocaleString(getLang(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

const serviceName = (x: string) => x.replace(/\._(tcp|udp)$/, "").replace(/^_/, "");

/** The card of a LAN device: what it is, how it was recognised, what it serves. */
export function lanDetailHtml(d: LanDevice, kv: (rows: [string, string | null | undefined][]) => string): string {
  const scheme = (port: number, cert: unknown) => (cert || [443, 5001, 8443].includes(port) ? "https" : "http");
  const ports = d.ports
    .map((p) => {
      const web = p.web;
      const href = web ? `${scheme(p.port, web.cert)}://${d.ip}:${p.port}/` : null;
      const what = [web?.title, web?.server, web?.cert ? `TLS: ${web.cert}` : null, p.banner].filter(Boolean).map(esc).join(" · ");
      return `<li><b>${p.port}</b> ${esc(p.service)}${what ? ` <small>${what}</small>` : ""}${href ? ` <a href="${esc(href)}" target="_blank" rel="noreferrer">${esc(t("lanOpen"))} ↗</a>` : ""}</li>`;
    })
    .join("");
  // what it showed in earlier scans and not in this one
  const past = d.past
    ? [
        ...d.past.names.filter((n) => !d.names.includes(n)),
        ...d.past.services.filter((x) => !d.services.includes(x)).map(serviceName),
        ...d.past.ports.filter((p) => !d.ports.some((x) => x.port === p)).map((p) => `${t("lanPort")} ${p}`),
      ].join(", ")
    : "";
  const pr = d.presence;
  const hours = pr
    ? `<span class="presence" role="img" aria-label="${esc(t("lanPresenceHours"))}" title="${esc(t("lanPresenceHours"))}">${pr.hours
        .map((h, i) => `<i title="${i} h: ${h === null ? "–" : `${Math.round(h * 100)} %`}" style="opacity:${h === null ? 0.06 : 0.15 + h * 0.85}"></i>`)
        .join("")}</span>`
    : "";
  return `<h2>${esc(lanName(d))}</h2>
    <p class="tag">${esc(tWhat(d.what, d.brand))}${d.online ? "" : ` · ${esc(t("lanOffline").toLowerCase())}`}</p>
    ${kv([
      [t("lanHostLink"), d.host ? `<span class="link" data-pick="h:${esc(d.host)}" tabindex="0" role="button">${esc(d.host)}</span> · ${esc(tHostRole(d.host))}` : null],
      [t("colIp"), esc(d.ip)],
      ["MAC", `<code>${esc(d.mac)}</code>${d.randomMac ? ` <small>${esc(t("lanRandomMac"))}</small>` : ""}`],
      [t("lanMaker"), esc(d.maker)],
      [t("lanModel"), esc(d.model)],
      [t("lanNames"), d.names.length ? esc(d.names.join(", ")) : null],
      [t("lanServices"), d.services.length ? esc(d.services.map(serviceName).join(", ")) : null],
      [t("lanHa"), d.ha ? esc([d.ha.name, d.ha.maker, d.ha.model, d.ha.area].filter(Boolean).join(" · ")) : null],
      [t("lanPast"), past ? esc(past) : null],
      [t("lanPresence"), pr ? `${Math.round(pr.share * 100)} % ${esc(t("lanPresenceOf"))} ${esc(fmtDate(pr.since))}${hours}` : null],
      [t("lanFirstSeen"), esc(fmtDate(d.firstSeen))],
      [t("lanLastSeen"), d.online ? esc(t("now")) : esc(`${fmtDate(d.lastSeen)} (${ago(d.lastSeen)})`)],
    ])}
    ${ports ? `<h3>${esc(t("lanPorts"))}</h3><ul class="ports">${ports}</ul>` : ""}`;
}
