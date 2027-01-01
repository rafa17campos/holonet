// Text mode: a console to look at everything with the keyboard. A menu of
// views, a list with a cursor, and next to it the same card the map opens, so
// nothing can be done on the map and not here. "/" filters, ":" goes anywhere.

import type { HoloState } from "../../shared/types.ts";
import { ALIASES, badges, columnOf, listsOf, placeOf, searchable, tabBadge, tabOf, TABS, tabTitle, VIEWS, viewOf, viewTitle, type Box, type Column, type Row, type TabId, type View, type ViewId } from "./consoleviews.ts";
import { esc } from "./editor.ts";
import { fill } from "./fill.ts";
import { ago, getLang, t, tEvent } from "./i18n.ts";
import { hits, lastWord, matches, parseQuery, plain, rank, type Term } from "./query.ts";
import { searchEntries, searchFor } from "./search.ts";
import { allAsked } from "./sources.ts";

/** What the console asks of the rest of the page. */
export interface ConsoleHost {
  /** Opens the card of a pick. "stay": a half-written form keeps its place; "gone": there is no such thing any more. */
  openCard: (pick: string) => "ok" | "stay" | "gone";
  /** A card for a row with nothing behind it on the map. */
  openPlain: (key: string, html: string) => boolean;
  closeCard: () => boolean;
  /** "pick:…" or "plain:…", or null when no card is open. */
  readonly cardKey: string | null;
  /** False when there is nothing to show. */
  open: (what: "map" | "settings" | "help" | "digest" | "jobs" | "lang") => boolean;
}

const THEMES = ["holo", "rebel", "amber", "sith"] as const;
type Theme = (typeof THEMES)[number];
const STORE = "holonet.console";
const HISTORY = "holonet.console.history";
const BOXES: Box[] = ["now", "machines", "sessions", "quotas", "log"];
/** Where the cursor starts: the quotas are on top to be seen, what is opened are the sessions. */
const firstList = (tab: TabId): ViewId | null => (tab === "ai" ? "sessions" : null);
/** The digit of each entry of the menu: the first ten have one. */
const digit = (i: number) => (i < 0 ? "" : i < 9 ? String(i + 1) : i === 9 ? "0" : "");

interface Place {
  /** Key of the row under the cursor, and where it was, should it go away. */
  key: string | null;
  at: number;
  filter: string;
  sort: Partial<Record<ViewId, Sort>>;
  /** The list the cursor goes to next, unless it is in it already. */
  land: ViewId | null;
}

interface Sort {
  id: string;
  down: boolean;
}

/** One of the lists on screen, with the rows the filter leaves. */
interface Part {
  id: ViewId;
  view: View;
  rows: Row[];
}

interface Suggestion {
  label: string;
  hint: string;
  icon?: string;
  /** What Tab leaves written. */
  fill: string;
  run?: () => unknown;
}

const load = <T>(key: string, fallback: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
  } catch {
    return fallback;
  }
};

export class Console {
  private el: HTMLElement;
  private nav: HTMLElement;
  private head: HTMLElement;
  private list: HTMLElement;
  private suggest: HTMLElement;
  private ps: HTMLElement;
  private idle: HTMLElement;
  private input: HTMLInputElement;
  private msg: HTMLElement;
  private keybar: HTMLElement;

  private host: ConsoleHost;
  private state: HoloState | null = null;
  private view: TabId = "home";
  private places = new Map<TabId, Place>();
  private trail: TabId[] = [];
  private parts: Part[] = [];
  /** Those of every part, one after another: the cursor goes through all of them. */
  private rows: Row[] = [];
  private terms: Term[] = [];

  private mode: "filter" | "command" | null = null;
  private suggestions: Suggestion[] = [];
  private picked = 0;
  private history: string[] = load(HISTORY, []);
  private past = -1;
  /** The list the cursor was in when the filter began to be typed. */
  private filteredFrom: ViewId | null = null;
  private flashTimer = 0;
  private followTimer = 0;
  private prefs: { theme: Theme; crt: boolean; view: TabId } = { theme: "holo", crt: true, view: "home", ...load(STORE, {}) };

  constructor(root: HTMLElement, host: ConsoleHost) {
    this.host = host;
    root.insertAdjacentHTML(
      "beforeend",
      `<main class="cx" hidden>
        <nav class="cx-nav"></nav>
        <section class="cx-main"><header class="cx-head"></header><div class="cx-list" tabindex="0" role="grid"></div></section>
        <footer class="cx-foot">
          <ul class="cx-suggest" id="cx-suggest" role="listbox" hidden></ul>
          <div class="cx-prompt"><span class="cx-ps"></span><input type="text" autocomplete="off" autocapitalize="off" spellcheck="false" role="combobox" aria-controls="cx-suggest" aria-expanded="false" hidden><span class="cx-idle"></span><span class="cx-msg" role="status"></span></div>
          <div class="cx-keys"></div>
        </footer>
      </main>`,
    );
    const q = <T extends HTMLElement>(sel: string) => root.querySelector(sel) as T;
    this.el = q(".cx");
    this.nav = q(".cx-nav");
    this.head = q(".cx-head");
    this.list = q(".cx-list");
    this.suggest = q(".cx-suggest");
    this.ps = q(".cx-ps");
    this.idle = q(".cx-idle");
    this.input = q<HTMLInputElement>(".cx-prompt input");
    this.msg = q(".cx-msg");
    this.keybar = q(".cx-keys");
    const last = tabOf(this.prefs.view); // it may be from when sessions and quotas had an entry each
    if (TABS.includes(last)) this.view = last;
    this.applyPrefs();
    this.bindMouse();
    this.bindPrompt();
    // before anybody else's: "/" and Ctrl+K are the search of the map
    document.addEventListener("keydown", (e) => this.onKey(e), true);
    document.addEventListener("keydown", (e) => {
      // after the dialogs: what they close is not for us
      if (e.key !== "Escape" || !this.listening(e) || (e.target as HTMLElement).closest("input, textarea, select")) return;
      e.preventDefault();
      this.escape();
    });
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  show(on: boolean): void {
    if (on === this.visible) return;
    this.el.hidden = !on;
    document.body.classList.toggle("cx-crt", on && this.prefs.crt);
    if (!on) return this.closePrompt();
    this.render();
    this.focusList();
  }

  setState(state: HoloState): void {
    this.state = state;
    if (!this.visible) return;
    // do not pull the text from under a selection being copied
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed && this.el.contains(sel.anchorNode)) return;
    this.render();
  }

  // --- where we are --------------------------------------------------------------------------

  private place(v: TabId = this.view): Place {
    let p = this.places.get(v);
    if (!p) this.places.set(v, (p = { key: null, at: 0, filter: "", sort: {}, land: firstList(v) }));
    return p;
  }

  /** The list a row is in; without one, that of the cursor. */
  private part(r: Row | null = this.row): Part | undefined {
    return this.parts.find((x) => r && x.rows.includes(r)) ?? this.parts[0];
  }

  /** The columns of the list the cursor is in, and those only the others have. */
  private get columns(): Column[] {
    const mine = this.part();
    const all = [...(mine?.view.columns ?? []), ...this.parts.filter((x) => x !== mine).flatMap((x) => x.view.columns)];
    return all.filter((k, i) => all.findIndex((x) => x.id === k.id) === i);
  }

  private get row(): Row | null {
    return this.rows[this.place().at] ?? null;
  }

  /** Changes the view; false when a half-written form did not let it. */
  go(to: ViewId | TabId, opts: { filter?: string; key?: string | null; back?: boolean } = {}): boolean {
    const v = tabOf(to);
    const was = this.view;
    const carded = this.host.cardKey !== null;
    if (v !== was && carded && !this.host.closeCard()) return false;
    if (v !== was && !opts.back) this.trail = [...this.trail.slice(-19), was];
    this.view = v;
    this.prefs.view = v;
    this.save();
    const p = this.place();
    if (opts.filter !== undefined) p.filter = opts.filter;
    if (opts.key !== undefined) p.key = opts.key;
    if (opts.filter !== undefined && opts.key === undefined) Object.assign(p, { key: null, at: 0, land: firstList(v) });
    if (v !== to) p.land = to as ViewId;
    if (v !== was) this.list.scrollTop = 0;
    this.render();
    if (v !== to) this.showList(to as ViewId);
    this.scrollToCursor();
    // the card stays open on what is under the cursor now
    if (carded && (v !== was || opts.filter !== undefined)) this.openRow();
    return true;
  }

  /** Shows a thing wherever its row is, with its card: from the search, a chip or the summary. */
  reveal(pick: string): void {
    const to = placeOf(pick);
    if (!to) return;
    // the filter left in that view may hide it
    if (!this.go(to.view, { filter: "", key: to.key || null })) return;
    if (!to.key) {
      const at = this.rows.findIndex((r) => r.pick === pick);
      if (at >= 0) this.move(at);
    }
    if (pick[0] === "g" || pick[0] === "q" || (pick[0] === "v" && !to.key)) return this.focusList();
    this.openRow();
    this.focusList();
  }

  /** Where a chip of the header leads. */
  fromChip(tab: "fleet" | "systems" | "threats" | "routes" | "lan" | "log", to: string): void {
    if (to.startsWith("#")) {
      const section = to.slice(1);
      if (section === "stopped") this.go("containers", { filter: "" });
      else if ((VIEWS as readonly string[]).includes(section)) this.go(section as ViewId, { filter: "" });
    } else if (to) return this.reveal(to);
    else this.go(({ fleet: "sessions", systems: "machines", threats: "alerts", routes: "sites", lan: "lan", log: "log" } as const)[tab], { filter: "" });
    this.focusList();
  }

  private step(by: number): void {
    this.go(TABS[(TABS.indexOf(this.view) + by + TABS.length) % TABS.length]);
  }

  private escape(): void {
    if (this.inCard()) return this.focusList();
    if (this.host.cardKey) return void this.host.closeCard();
    if (this.place().filter) return this.clearFilter();
    this.back();
  }

  /** All the rows again, with the cursor still on the one it was on. */
  private clearFilter(): void {
    const p = this.place();
    const row = this.row;
    Object.assign(p, { filter: "", key: row?.key ?? null, land: row ? null : firstList(this.view) });
    this.render();
    this.scrollToCursor();
    if (!row && this.host.cardKey) this.move(p.at);
  }

  private back(): void {
    const v = this.trail.at(-1) ?? (this.view === "home" ? null : "home");
    if (v && this.go(v, { back: true })) this.trail.pop();
  }

  // --- the cursor and the card -----------------------------------------------------------------

  private move(to: number, follow = true): void {
    if (!this.rows.length) return;
    const p = this.place();
    p.at = Math.max(0, Math.min(this.rows.length - 1, to));
    p.key = this.rows[p.at].key;
    p.land = null;
    this.mark();
    this.scrollToCursor();
    if (!follow || !this.host.cardKey) return;
    // holding the key down does not open every card on the way
    window.clearTimeout(this.followTimer);
    this.followTimer = window.setTimeout(() => this.host.cardKey && this.openRow(), 120);
  }

  private pageRows(): number {
    const row = this.list.querySelector<HTMLElement>("[data-i]");
    return Math.max(1, Math.floor(this.list.clientHeight / (row?.offsetHeight || 24)) - 2);
  }

  private mark(): void {
    const at = this.place().at;
    const part = this.part();
    for (const el of this.list.querySelectorAll<HTMLElement>("[data-i]")) {
      const on = Number(el.dataset.i) === at;
      el.classList.toggle("on", on);
      el.setAttribute("aria-selected", String(on));
    }
    if (this.rows.length) this.list.setAttribute("aria-activedescendant", `cx-r${at}`);
    else this.list.removeAttribute("aria-activedescendant");
    this.renderKeys();
    for (const el of this.el.querySelectorAll<HTMLElement>(".cx-at")) {
      const here = part && el.dataset.at === part.id && this.row;
      el.textContent = here ? `${part.rows.indexOf(here) + 1}/` : "";
    }
  }

  private scrollToCursor(): void {
    const at = this.place().at;
    // the title and the header row are part of the way up
    if (at === 0) return void (this.list.scrollTop = 0);
    const row = this.list.querySelector(`#cx-r${at}`);
    if (this.row && this.part()?.rows[0] === this.row) row?.closest(".cx-part")?.querySelector("h3")?.scrollIntoView({ block: "nearest" });
    row?.scrollIntoView({ block: "nearest" });
  }

  /** As much as fits of a list that was asked for by its name. */
  private showList(id: ViewId): void {
    const part = this.list.querySelector(`.cx-part[data-part="${id}"]`)?.getBoundingClientRect();
    const view = this.list.getBoundingClientRect();
    if (part && (part.top < view.top || part.bottom > view.bottom)) this.list.scrollTop += part.top - view.top;
    // nobody set the quotas up: say it, or it looks like the order did nothing
    if (this.state && !this.parts.some((x) => x.id === id)) this.flash(`${viewTitle(id)}: ${t("cxOff")}`, "warn");
  }

  private openRow(): boolean {
    const r = this.row;
    if (!r) return false;
    if (r.pick) {
      const got = this.host.openCard(r.pick);
      if (got !== "gone") return got === "ok";
    }
    return this.host.openPlain(r.key, this.plainCard(r));
  }

  /** A row with no card of its own: all it says, without the cuts of the columns. */
  private plainCard(r: Row): string {
    const [first, ...rest] = (this.part(r)?.view.columns ?? []).filter((k) => r.cells[k.id]?.html);
    const name = r.cells.name ?? r.cells.event ?? r.cells.line ?? r.cells[first?.id];
    return `<h2>${esc(name?.text ?? "")}</h2>
      ${r.url ? `<div class="actions"><a class="btn" href="${esc(r.url)}" target="_blank" rel="noreferrer">${esc(t("lanOpen"))} ↗</a></div>` : ""}
      <dl>${[first, ...rest].filter((k) => k && r.cells[k.id] !== name).map((k) => `<dt>${esc(k.label)}</dt><dd>${r.cells[k.id].html}</dd>`).join("")}</dl>
      ${r.acts ? `<div class="f-open">${r.acts}</div>` : ""}`;
  }

  /** The card was closed or changed by itself. */
  cardChanged(): void {
    if (!this.visible) return;
    this.renderKeys();
    if (!this.host.cardKey && (document.activeElement === document.body || !document.activeElement)) this.focusList();
  }

  private card = () => document.querySelector<HTMLElement>(".panel .detail:not([hidden])");
  private inCard = () => Boolean(document.activeElement?.closest(".panel"));
  private focusList = () => this.list.focus({ preventScroll: true });

  private enter(): void {
    const r = this.row;
    if (!r) return;
    if (!r.pick && r.go) return void this.go(r.go, { filter: "" });
    const open = this.host.cardKey;
    if (open === `pick:${r.pick}` || open === `plain:${r.key}`) return this.focusCard();
    this.openRow();
  }

  /** What can take the keyboard in the card. */
  private stops(): HTMLElement[] {
    return [...(this.card()?.querySelectorAll<HTMLElement>("a[href], button, summary, input, select, textarea, [tabindex='0']") ?? [])].filter((x) => x.offsetParent !== null && !x.classList.contains("close"));
  }

  private focusCard(): void {
    const card = this.card();
    if (!card) return;
    (this.stops()[0] ?? card.querySelector<HTMLElement>(".close"))?.focus();
  }

  private walkCard(by: number): void {
    const stops = this.stops();
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const next = stops[Math.max(0, Math.min(stops.length - 1, at + by))];
    if (next && next !== document.activeElement) next.focus();
    // nothing further on: there may be text left to read
    else this.card()?.scrollBy({ top: by * 80 });
  }

  // --- what can be done with a row ------------------------------------------------------------------

  /** The button of an action, in the row or in its card. */
  private button(sel: string): HTMLElement | null {
    const own = this.list.querySelector<HTMLElement>(`#cx-r${this.place().at} :is(${sel})`);
    return own ?? this.card()?.querySelector<HTMLElement>(sel) ?? null;
  }

  private press(sel: string, missing: string): void {
    if (!this.button(sel)) {
      if (!this.row?.pick || !this.openRow()) return this.flash(missing, "warn");
    }
    const b = this.button(sel);
    if (b) b.click();
    else this.flash(missing, "warn");
  }

  private openLink(): void {
    const url = this.row?.url;
    if (url) window.open(url, "_blank", "noopener,noreferrer");
    else this.flash(t("cxNoLink"), "warn");
  }

  private async copy(): Promise<void> {
    const text = this.row?.copy;
    if (!text) return this.flash(t("cxNoCopy"), "warn");
    try {
      await navigator.clipboard.writeText(text);
      this.flash(`${t("copied")}: ${text}`, "ok");
    } catch {
      this.flash(t("cxCopyFailed"), "warn");
    }
  }

  /** The "not applicable" buttons of the card, which come from the server a moment later. */
  private async markCve(): Promise<void> {
    if (!this.row?.pick?.startsWith("c:")) return this.flash(t("cxNoMark"), "warn");
    if (!this.card() && !this.openRow()) return;
    const key = this.host.cardKey;
    for (let i = 0; i < 20 && this.host.cardKey === key; i++) {
      const b = this.card()?.querySelector<HTMLElement>("[data-vex-open]");
      if (b) {
        b.closest("details")?.setAttribute("open", "");
        return b.focus();
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    this.flash(t("cxNoMark"), "warn");
  }

  private sortNext(): void {
    const part = this.part();
    if (this.view === "home" || !part) return;
    const ids = part.view.columns.filter((k) => !k.hidden && k.label).map((k) => k.id);
    const sort = this.place().sort[part.id];
    const at = sort ? ids.indexOf(sort.id) : -1;
    this.sortBy(at + 1 < ids.length ? ids[at + 1] : null);
  }

  /** Sorts a list: the one of the cursor if it has that column, else the one that does. */
  private sortBy(id: string | null, down = false, part = this.part()): void {
    const has = (x?: Part) => x?.view.columns.find((k) => k.id === id);
    if (id && !has(part)) part = this.parts.find(has);
    if (!part) return;
    const k = has(part);
    const here = part === this.part();
    this.place().sort[part.id] = id ? { id, down } : undefined;
    this.render();
    // sorting the other list is no reason to leave it
    if (here) this.scrollToCursor();
    this.flash(k ? `${t("cxSortedBy")} ${k.label.toLowerCase()} ${down ? "▼" : "▲"}` : t("cxSortedDefault"));
  }

  // --- keys ----------------------------------------------------------------------------------------

  /** Is this key for the console? Not while a dialog is over it. */
  private listening(e: KeyboardEvent): boolean {
    return this.visible && !e.defaultPrevented && !document.querySelector(".legend:not([hidden]), .search:not([hidden])");
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.listening(e)) return;
    const target = e.target as HTMLElement;
    const take = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
      take();
      return this.prompt("command");
    }
    if (target.closest("input, textarea, select") || e.metaKey || e.altKey || e.key === "Escape") return;
    if (e.ctrlKey) {
      if (e.key !== "d" && e.key !== "u") return;
      take();
      return this.move(this.place().at + (e.key === "d" ? 1 : -1) * Math.ceil(this.pageRows() / 2));
    }
    // a button, a link or a row of a card does its own thing with these
    const own = target.closest("button, a, summary, [role=button]");
    if (own && (e.key === "Enter" || e.key === " " || e.key === "Tab")) return;
    if (e.key === "Tab") {
      if (e.shiftKey || !this.card() || this.inCard()) return;
      take();
      return this.focusCard();
    }
    if (this.inCard()) {
      const by = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
      if (by) {
        take();
        return this.walkCard(by);
      }
      if (e.key === "h" || e.key === "ArrowLeft") {
        take();
        return this.focusList();
      }
      if (/^(Page|Home|End| $|l$|ArrowRight)/.test(e.key)) return;
    }
    if (this.command(e.key, e.shiftKey)) take();
  }

  /** Does what a key means; false when it means nothing. Also what the key bar's buttons call. */
  private command(key: string, shift = false): boolean {
    const at = this.place().at;
    const byDigit = /^[0-9]$/.test(key) ? TABS[(Number(key) + 9) % 10] : null;
    if (byDigit) return this.go(byDigit), this.focusList(), true;
    switch (key) {
      case "j": case "ArrowDown": this.move(at + 1); break;
      case "k": case "ArrowUp": this.move(at - 1); break;
      case "g": case "Home": this.move(0); break;
      case "G": case "End": this.move(this.rows.length - 1); break;
      case "PageDown": this.move(at + this.pageRows()); break;
      case "PageUp": this.move(at - this.pageRows()); break;
      case " ": this.move(at + (shift ? -1 : 1) * this.pageRows()); break;
      case "l": case "ArrowRight": case "]": this.step(1); break;
      case "h": case "ArrowLeft": case "[": this.step(-1); break;
      case "Enter": this.enter(); break;
      case "Backspace": this.back(); break;
      case "J": this.card()?.scrollBy({ top: 120 }); break;
      case "K": this.card()?.scrollBy({ top: -120 }); break;
      case "/": this.prompt("filter"); break;
      case ":": this.prompt("command"); break;
      case "?": this.host.open("help"); break;
      case "m": this.host.open("map"); break;
      case "s": this.sortNext(); break;
      case "S": {
        const sorts = this.place().sort;
        const part = [this.part(), ...this.parts].find((x) => x && sorts[x.id]);
        const sort = part && sorts[part.id];
        if (sort) this.sortBy(sort.id, !sort.down, part);
        break;
      }
      case "o": this.openLink(); break;
      case "y": void this.copy(); break;
      case "e": this.press("[data-edit]", t("cxNoEdit")); break;
      case "z": this.press("[data-snooze], [data-wake]", t("cxNoSnooze")); break;
      case "t": this.press("[data-job]", t("cxNoTask")); break;
      case "M": this.press("[data-merge]", t("cxNoMerge")); break;
      case "c": this.press("[data-copy][data-label]", t("cxNoTask")); break;
      case "x": void this.markCve(); break;
      default: return false;
    }
    return true;
  }

  private bindMouse(): void {
    this.nav.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-view]");
      if (!b) return;
      this.go(b.dataset.view as TabId);
      this.focusList();
    });
    this.head.addEventListener("click", (e) => {
      const el = e.target as HTMLElement;
      if (el.closest("[data-clear]")) {
        this.clearFilter();
        this.focusList();
      } else if (el.closest("[data-refilter]")) this.prompt("filter");
    });
    this.list.addEventListener("click", (e) => {
      const el = e.target as HTMLElement;
      const box = el.closest<HTMLElement>("[data-goto]");
      if (box) return void this.go(box.dataset.goto as ViewId);
      const th = el.closest<HTMLElement>("th[data-sort]");
      if (th) {
        const id = th.dataset.sort!;
        const part = this.parts.find((x) => x.id === th.closest<HTMLElement>("[data-list]")!.dataset.list);
        const now = part && this.place().sort[part.id];
        return now?.id !== id ? this.sortBy(id, false, part) : now.down ? this.sortBy(null, false, part) : this.sortBy(id, true, part);
      }
      const row = el.closest<HTMLElement>("[data-i]");
      if (!row) return;
      const own = el.closest("a, button");
      this.move(Number(row.dataset.i), !own);
      if (own || !document.getSelection()?.isCollapsed) return;
      if (!this.row?.pick && this.row?.go) this.enter();
      else this.openRow();
      this.focusList();
    });
    this.keybar.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-key]");
      if (!b) return;
      if (b.dataset.key === "Escape") this.escape();
      else this.command(b.dataset.key!);
    });
    const line = this.el.querySelector(".cx-prompt")!;
    // a second click beside the field would take the keyboard from it, and close it
    line.addEventListener("mousedown", (e) => this.mode && e.target !== this.input && e.preventDefault());
    line.addEventListener("click", () => this.mode ?? this.prompt("command"));
    this.suggest.addEventListener("mousedown", (e) => e.preventDefault()); // the field keeps the keyboard
    this.suggest.addEventListener("click", (e) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>("[data-s]");
      if (li) this.accept(this.suggestions[Number(li.dataset.s)], this.mode === "command");
    });
  }

  // --- the prompt ------------------------------------------------------------------------------------

  prompt(mode: "filter" | "command", text?: string): void {
    this.mode = mode;
    this.filteredFrom = this.part()?.id ?? null;
    this.input.hidden = false;
    this.input.value = text ?? (mode === "filter" ? this.place().filter : "");
    this.input.setAttribute("aria-label", t(mode === "filter" ? "cxFilter" : "cxCommand"));
    this.input.placeholder = t(mode === "filter" ? (this.view === "home" ? "cxFilterHintHome" : "cxFilterHint") : "cxCommandHint");
    this.el.classList.add("typing");
    this.picked = 0;
    this.past = -1;
    this.renderPrompt();
    this.input.focus();
  }

  private closePrompt(): void {
    if (!this.mode) return;
    this.mode = null;
    this.input.hidden = true;
    this.el.classList.remove("typing");
    this.suggestions = [];
    this.renderPrompt();
    this.focusList();
  }

  private bindPrompt(): void {
    this.input.addEventListener("input", () => {
      this.picked = 0;
      if (this.mode === "filter") this.setFilter(this.input.value);
      this.renderPrompt();
    });
    this.input.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      const take = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      const up = e.key === "ArrowUp";
      if (e.key === "Escape") {
        take();
        if (this.mode === "filter") this.clearFilter();
        this.closePrompt();
      } else if (e.key === "Backspace" && !this.input.value) {
        take();
        this.closePrompt();
      } else if (up || e.key === "ArrowDown") {
        take();
        // while filtering they walk the list; in a command, what is on offer, or what was typed before
        if (this.mode === "filter") this.move(this.place().at + (up ? -1 : 1));
        else if (this.past >= 0 || (up && !this.input.value && this.history.length)) this.recall(up ? 1 : -1);
        else {
          const n = this.suggestions.length || 1;
          this.picked = (this.picked + (up ? n - 1 : 1)) % n;
          this.renderPrompt(false);
        }
      } else if (e.key === "Tab") {
        take();
        const s = this.suggestions[this.picked];
        if (s) this.accept(s, false);
      } else if (e.key === "Enter") {
        take();
        if (this.mode === "filter") return this.closePrompt();
        const s = this.suggestions[this.picked];
        if (s) this.accept(s, true);
        else this.flash(t("cxUnknown").replace("{c}", this.input.value.trim()), "warn");
      }
    });
    this.input.addEventListener("blur", () => window.setTimeout(() => {
      // a click elsewhere: the filter stays, the prompt goes
      if (this.mode && document.activeElement !== this.input && document.hasFocus()) {
        const to = document.activeElement as HTMLElement | null;
        this.closePrompt();
        if (to && to !== document.body) to.focus();
      }
    }));
  }

  private recall(by: number): void {
    this.past = Math.max(-1, Math.min(this.history.length - 1, this.past + by));
    this.input.value = this.past < 0 ? "" : this.history[this.past];
    this.picked = 0;
    this.renderPrompt();
  }

  private accept(s: Suggestion, run: boolean): void {
    if (!run || !s.run) {
      this.input.value = s.fill;
      this.picked = 0;
      if (this.mode === "filter") this.setFilter(s.fill);
      this.renderPrompt();
      return this.input.focus();
    }
    const typed = this.input.value.trim();
    if (typed) {
      this.history = [typed, ...this.history.filter((x) => x !== typed)].slice(0, 50);
      localStorage.setItem(HISTORY, JSON.stringify(this.history));
    }
    this.closePrompt();
    s.run();
  }

  private setFilter(text: string): void {
    const p = this.place();
    // the best place to look is the top of what is left
    Object.assign(p, { filter: text, key: null, at: 0, land: this.filteredFrom });
    this.render();
    this.scrollToCursor();
    if (this.host.cardKey) this.move(p.at);
  }

  /** The columns of a list by any of their names: "host", "máquina". */
  private columnId = (name: string): string | null => columnOf(this.columns, name);

  /** For "/": names of columns, and the values one has. */
  private filterSuggestions(): Suggestion[] {
    if (this.view === "home") return [];
    const { before, word } = lastWord(this.input.value);
    const m = /^(-?)([\p{L}\p{N}]+)([:<>])(.*)$/u.exec(word);
    const id = m ? this.columnId(plain(m[2])) : null;
    if (m && id) {
      if (m[3] !== ":") return [];
      const seen = new Map<string, number>();
      for (const r of this.parts.flatMap((x) => x.view.rows)) {
        const v = r.cells[id]?.text.trim();
        if (v && v.length < 40) seen.set(v, (seen.get(v) ?? 0) + 1);
      }
      const typed = m[4].replace(/"/g, "");
      return [...seen]
        .filter(([v]) => rank(v, typed) < 2 && plain(v) !== plain(typed))
        .sort((a, b) => rank(a[0], typed) - rank(b[0], typed) || b[1] - a[1])
        .slice(0, 8)
        .map(([v, n]) => ({ label: v, hint: String(n), fill: `${before}${m[1]}${m[2]}:${v.includes(" ") ? `"${v}"` : v} ` }));
    }
    const minus = word.startsWith("-") ? "-" : "";
    const typed = word.slice(minus.length);
    return this.columns
      .filter((k) => k.label && (rank(k.id, typed) === 0 || rank(k.label, typed) === 0))
      .map((k) => ({ label: `${k.id}:`, hint: k.label === k.id ? "" : k.label, fill: `${before}${minus}${k.id}:` }));
  }

  /** For ":": views, orders and anything by its name. */
  private commandSuggestions(): Suggestion[] {
    const typed = this.input.value.trimStart();
    const [first, ...others] = typed.split(/\s+/);
    const rest = typed.slice(first.length).trim();
    const word = plain(first);
    const out: (Suggestion & { rank: number })[] = [];
    const add = (names: string[], label: string, hint: string, icon: string, run: () => unknown, args = "") => {
      const r = word ? Math.min(...names.map((n) => (plain(n) === word ? -1 : plain(n).startsWith(word) ? 0 : 9))) : 0;
      // with something behind, the first word has to be the whole name
      if (r === 9 || (rest && r !== -1)) return;
      out.push({ label, hint, icon, fill: `${names[0]}${args ? ` ${args}` : " "}`, run, rank: r });
    };
    // as in the menu until something is typed; then "ai" goes last, for ":a" to be the alerts
    const views: (ViewId | TabId)[] = word ? [...VIEWS, "ai"] : TABS.flatMap((tab) => (tab === "ai" ? [tab, ...listsOf(tab)] : [tab]));
    for (const v of views) {
      const title = v === "ai" ? tabTitle(v) : viewTitle(v);
      const key = digit((TABS as readonly string[]).indexOf(v));
      add([v, ...(v === "ai" ? ["ia"] : ALIASES[v]), title], rest ? `${title} /${rest}` : title, key ? `:${v}   ${key}` : `:${v}`, "▤", () => this.go(v, { filter: rest }));
    }
    for (const theme of THEMES) if (!rest || theme.startsWith(plain(rest))) add(["theme", "tema"], `${t("cxTheme")}: ${t(({ holo: "cxThemeHolo", rebel: "cxThemeRebel", amber: "cxThemeAmber", sith: "cxThemeSith" } as const)[theme])}`, `:theme ${theme}`, "◐", () => this.setTheme(theme), theme);
    if (this.view !== "home") for (const k of this.columns) if (!k.hidden && k.label && (!rest || rank(k.id, others[0]) === 0 || rank(k.label, others[0]) === 0) && (rest || word)) add(["sort", "orden"], `${t("cxSort")}: ${k.label}`, `:sort ${k.id}`, "⇅", () => this.sortBy(k.id, /-|desc/.test(others[1] ?? "")), k.id);
    if (!rest) {
      add(["map", "mapa", "quit", "q", "salir"], t("viewMapHint"), ":map   m", "◎", () => this.host.open("map"));
      add(["digest", "novedades", "visita"], t("sinceVisit"), ":digest", "↺", () => this.host.open("digest") || this.flash(t("cxNoDigest")));
      add(["jobs", "encargos", "tareas"], t("jobRecent"), ":jobs", "✦", () => this.host.open("jobs"));
      add(["settings", "ajustes", "config"], t("settingsTitle"), ":settings", "⚙", () => this.host.open("settings"));
      add(["lang", "idioma"], getLang() === "es" ? "English" : "Español", ":lang", "⚑", () => this.host.open("lang"));
      add(["crt", "scanlines"], t(this.prefs.crt ? "cxCrtOff" : "cxCrtOn"), ":crt", "▦", () => this.setCrt(!this.prefs.crt));
      add(["help", "ayuda", "?"], t("cxHelp"), ":help   ?", "?", () => this.host.open("help"));
    }
    out.sort((a, b) => a.rank - b.rank);
    if (word.length > 1 && this.state) {
      for (const e of searchFor(searchEntries(this.state), typed)) out.push({ label: e.name, hint: e.sub, icon: e.icon, fill: e.name, run: () => this.reveal(e.pick), rank: 5 });
    }
    return out;
  }

  private renderPrompt(again = true): void {
    if (again) this.suggestions = this.mode === "filter" ? this.filterSuggestions() : this.mode === "command" ? this.commandSuggestions() : [];
    this.ps.textContent = this.mode === "filter" ? "/" : this.mode === "command" ? ":" : `holonet:${this.view}`;
    // no cursor here until there is a field to write in: the letters are keys
    fill(this.idle, esc(t("cxIdle")).replace("{k}", "<kbd>:</kbd>"));
    this.suggest.hidden = !this.suggestions.length;
    this.suggest.className = `cx-suggest ${this.mode ?? ""}`;
    this.input.setAttribute("aria-expanded", String(this.suggestions.length > 0));
    fill(this.suggest, this.suggestions.map((s, i) => `<li data-s="${i}" id="cx-s${i}" role="option" aria-selected="${i === this.picked}" class="${i === this.picked ? "on" : ""}">${s.icon ? `<i>${s.icon}</i>` : ""}<b>${esc(s.label)}</b> <small>${esc(s.hint)}</small></li>`).join(""));
    this.input.setAttribute("aria-activedescendant", this.suggestions.length ? `cx-s${this.picked}` : "");
    this.suggest.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }

  private flash(text: string, tone: "ok" | "warn" | "" = ""): void {
    window.clearTimeout(this.flashTimer);
    this.msg.className = `cx-msg flash ${tone}`;
    this.msg.textContent = text;
    this.flashTimer = window.setTimeout(() => {
      this.flashTimer = 0;
      this.renderNews();
    }, 3500);
  }

  /** The last thing that happened, at the end of the prompt. */
  private renderNews(): void {
    if (this.flashTimer) return;
    const e = this.state?.events[0];
    this.msg.className = "cx-msg";
    this.msg.textContent = e ? `${ago(e.at)} · ${tEvent(e.kind, e.subject, e.host, e.detail, e.level)}` : "";
  }

  // --- looks ---------------------------------------------------------------------------------------------

  private setTheme(theme: Theme): void {
    this.prefs.theme = theme;
    this.applyPrefs();
  }

  private setCrt(on: boolean): void {
    this.prefs.crt = on;
    document.body.classList.toggle("cx-crt", on && this.visible);
    this.save();
  }

  private applyPrefs(): void {
    if (!THEMES.includes(this.prefs.theme)) this.prefs.theme = "holo";
    document.body.dataset.cxTheme = this.prefs.theme;
    this.save();
  }

  private save(): void {
    localStorage.setItem(STORE, JSON.stringify(this.prefs));
  }

  // --- drawing ---------------------------------------------------------------------------------------------

  render(): void {
    if (!this.visible) return;
    const st = this.state;
    this.renderPrompt(false);
    if (!st) {
      this.parts = [];
      fill(this.list, `<p class="cx-empty">${esc(t("reconnecting"))}</p>`);
      return;
    }
    // who does not ask for the quotas does not need to be told there are none
    this.parts = listsOf(this.view).map((id) => ({ id, view: viewOf(id, st), rows: [] as Row[] })).filter((x) => x.id !== "quotas" || x.view.rows.length || !st.sources.quotas.off);
    const p = this.place();
    this.terms = parseQuery(p.filter, this.columnId);
    for (const x of this.parts) {
      // a condition on a column is only about the lists that have it
      const about = this.terms.every((k) => !k.field || x.view.columns.some((c) => c.id === k.field));
      const found = !this.terms.length ? x.view.rows : about ? x.view.rows.filter((r) => matches(searchable(r), this.terms)) : [];
      const sort = p.sort[x.id];
      x.rows = sort ? this.sorted(found, sort) : this.view === "home" ? BOXES.flatMap((b) => found.filter((r) => r.box === b)) : found;
    }
    this.rows = this.parts.flatMap((x) => x.rows);
    const land = this.parts.find((x) => x.id === p.land);
    if (land?.rows.length && !land.rows.some((r) => r.key === p.key)) p.key = land.rows[0].key;
    // one with nothing yet, as when the server has just started, is waited for
    if (!land || land.view.rows.length) p.land = null;
    // the cursor goes with its row; without it, it stays where it was
    const at = p.key === null ? -1 : this.rows.findIndex((r) => r.key === p.key);
    p.at = at >= 0 ? at : Math.max(0, Math.min(p.at, this.rows.length - 1));
    if (at >= 0 || p.key !== null) p.key = this.rows[p.at]?.key ?? p.key;

    this.renderNav(st);
    this.renderHead();
    this.list.setAttribute("aria-label", tabTitle(this.view));
    this.list.classList.toggle("home", this.view === "home");
    fill(this.list, this.view === "home" ? this.homeHtml(st) : this.tablesHtml());
    this.mark();
    this.highlight();
    this.renderNews();
    // a plain card is ours to keep up to date
    const plainOpen = this.rows.find((r) => this.host.cardKey === `plain:${r.key}`);
    if (plainOpen) this.host.openPlain(plainOpen.key, this.plainCard(plainOpen));
  }

  private sorted(rows: Row[], by: Sort): Row[] {
    const collator = new Intl.Collator(getLang(), { numeric: true });
    return [...rows].sort((a, b) => {
      const [x, y] = [a.cells[by.id]?.sort ?? null, b.cells[by.id]?.sort ?? null];
      // what has nothing to say goes last, whichever way round
      const blank = (v: unknown) => v === null || v === "";
      if (blank(x) || blank(y)) return Number(blank(x)) - Number(blank(y));
      const d = typeof x === "number" && typeof y === "number" ? x - y : collator.compare(String(x), String(y));
      return by.down ? -d : d;
    });
  }

  private renderNav(st: HoloState): void {
    const b = badges(st);
    fill(this.nav, TABS.map((v, i) => ({ v, i, badge: tabBadge(b, v) })).map(({ v, i, badge }) => `${i === 10 ? "<hr>" : ""}<button data-view="${v}" class="${v === this.view ? "on" : ""}" ${v === this.view ? 'aria-current="page"' : ""}><kbd>${digit(i) || "·"}</kbd><span>${esc(tabTitle(v))}</span>${badge.n ? `<b class="cx-${badge.tone}">${badge.n}</b>` : ""}</button>`).join(""));
    if (this.nav.scrollWidth > this.nav.clientWidth) this.nav.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "center" });
  }

  private renderHead(): void {
    const p = this.place();
    const only = this.parts.length === 1 ? this.parts[0] : null; // with more, each says its own
    const by = only && p.sort[only.id];
    const sort = by && only.view.columns.find((k) => k.id === by.id);
    fill(this.head, `<h2>${esc(tabTitle(this.view))}</h2>
      ${!only || (this.view === "home" && !p.filter) ? "" : this.countHtml(only)}
      ${p.filter ? `<span class="cx-filter"><button data-refilter title="/">/${esc(p.filter)}</button><button data-clear aria-label="${esc(t("cxClear"))}" title="Esc">✕</button></span>` : ""}
      ${sort ? `<span class="cx-dim">⇅ ${esc(sort.label)} ${by.down ? "▼" : "▲"}</span>` : ""}
      ${only?.view.note ? `<span class="cx-note">${only.view.note}</span>` : ""}`);
  }

  /** "3/12 of 40"; the "3/" is for mark(), only in the list of the cursor. */
  private countHtml({ id, view, rows }: Part): string {
    return `<span class="cx-count"><span class="cx-at" data-at="${id}"></span>${rows.length}${rows.length === view.rows.length ? "" : ` ${esc(t("cxOf"))} ${view.rows.length}`}</span>`;
  }

  private tablesHtml(): string {
    if (this.terms.length && !this.rows.length) return `<p class="cx-empty">${esc(t("cxNoMatch"))} <kbd>Esc</kbd></p>`;
    if (this.parts.length === 1) return this.rows.length ? this.tableHtml(this.parts[0], 0) : `<p class="cx-empty">${esc(this.parts[0].view.empty)}</p>`;
    let from = 0;
    return this.parts.map((x) => {
      const at = from;
      from += x.rows.length;
      if (this.terms.length && !x.rows.length) return "";
      // a grid may hold no headings: the title names the rows instead
      return `<section class="cx-part" data-part="${x.id}" role="none"><h3 role="none"><span id="cx-t-${x.id}">${esc(viewTitle(x.id))}</span>${this.countHtml(x)}${x.view.note ? `<span class="cx-note">${x.view.note}</span>` : ""}</h3>${x.rows.length ? this.tableHtml(x, at) : `<p class="cx-none">${esc(x.view.empty)}</p>`}</section>`;
    }).join("");
  }

  /** One list; its first row is number `from` of those on screen. */
  private tableHtml({ id, view, rows }: Part, from: number): string {
    const sort = this.place().sort[id];
    const cols = view.columns.filter((k) => !k.hidden);
    const cls = (k: Column) => (k.drop ? ` class="d${k.drop}"` : "");
    const named = this.parts.length > 1 ? ` aria-labelledby="cx-t-${id}"` : "";
    return `<table role="none" data-list="${id}"><colgroup>${cols.map((k) => `<col${cls(k)}${k.w ? ` style="width:calc(${k.w}ch + 13px)"` : ""}>`).join("")}</colgroup>
      <thead role="rowgroup"${named}><tr role="row">${cols.map((k) => `<th role="columnheader"${cls(k)} data-sort="${k.id}"${sort?.id === k.id ? ` aria-sort="${sort.down ? "descending" : "ascending"}"` : ""}>${esc(k.label)}${sort?.id === k.id ? (sort.down ? " ▼" : " ▲") : ""}</th>`).join("")}</tr></thead>
      <tbody role="rowgroup"${named}>${rows
        .map((r, j) => `<tr role="row" id="cx-r${from + j}" data-i="${from + j}" data-key="${esc(r.key)}" class="t-${r.tone || "plain"}">${cols.map((k, n) => `<td role="gridcell"${cls(k)}>${r.cells[k.id]?.html ?? ""}${n || !r.acts ? "" : `<span class="cx-acts">${r.acts}</span>`}</td>`).join("")}</tr>`)
        .join("")}</tbody></table>`;
  }

  private homeHtml(st: HoloState): string {
    const names: Record<Box, [string, ViewId | null]> = { now: [t("now"), null], machines: [t("textMachines"), "machines"], sessions: [t("cxActive"), "sessions"], quotas: [t("quotaTitle"), "quotas"], log: [t("textLog"), "log"] };
    let i = 0;
    return `<div class="cx-home">${BOXES.map((b) => {
      const rows = this.rows.filter((r) => r.box === b);
      const [name, to] = names[b];
      const from = i;
      i += rows.length;
      // no news is good news only when everybody has been asked
      const calm = b === "now" && !rows.length && !this.terms.length ? `<p class="cx-calm">${allAsked(st) ? `<span class="cx-ok">✓</span> ${esc(t("nothingPending"))}` : "…"}</p>` : "";
      if (!rows.length && !calm) return "";
      return `<section class="cx-box b-${b}" role="rowgroup"><h3>${to ? `<button data-goto="${to}" tabindex="-1">${esc(name)}</button>` : esc(name)}${b === "now" && rows.length ? ` <b>${rows.length}</b>` : ""}</h3>${calm}${rows.map((r, n) => `<div class="cx-line t-${r.tone || "plain"}" role="row" id="cx-r${from + n}" data-i="${from + n}"><div role="gridcell">${r.cells.line.html}</div>${r.acts ? `<span class="cx-acts">${r.acts}</span>` : ""}</div>`).join("")}</section>`;
    }).join("")}${this.terms.length && !this.rows.length ? `<p class="cx-empty">${esc(t("cxNoMatch"))} <kbd>Esc</kbd></p>` : ""}</div>`;
  }

  /** Lights up what was looked for, without touching the page (where the browser can). */
  private highlight(): void {
    if (!("highlights" in CSS)) return;
    CSS.highlights.delete("cx-hit");
    if (!this.terms.length) return;
    const ranges: Range[] = [];
    for (const row of this.list.querySelectorAll("[data-i]")) {
      const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        for (const [a, b] of hits(n.nodeValue ?? "", this.terms)) {
          const r = new Range();
          r.setStart(n, a);
          r.setEnd(n, b);
          ranges.push(r);
        }
      }
    }
    if (ranges.length) CSS.highlights.set("cx-hit", new Highlight(...ranges));
  }

  /** The keys that do something here and now. */
  private renderKeys(): void {
    const r = this.row;
    const card = this.host.cardKey !== null;
    const has = (sel: string) => this.button(sel) !== null;
    const container = r?.pick?.startsWith("c:") ?? false;
    const keys: [key: string, shown: string, label: string, on: unknown][] = [
      ["Enter", "⏎", t(card ? "cxKeyInto" : "cxKeyOpen"), r],
      ["/", "/", t("cxFilter"), true],
      [":", ":", t("cxCommand"), true],
      ["o", "o", t("lanOpen"), r?.url],
      ["y", "y", t("copy"), r?.copy],
      ["e", "e", t("edit"), has("[data-edit]")],
      ["z", "z", t(has("[data-wake]") ? "snoozeEnd" : "snooze"), has("[data-snooze], [data-wake]")],
      ["t", "t", t("jobTitle"), has("[data-job]")],
      ["M", "M", t("mergeDo"), has("[data-merge]")],
      ["x", "x", t("cxKeyMark"), container && card],
      ["s", "s", t("cxSort"), this.view !== "home"],
      ["Escape", "esc", t(card ? "close" : this.place().filter ? "cxClear" : "pkBack"), card || this.place().filter || this.trail.length || this.view !== "home"],
      ["m", "m", t("viewMap"), true],
      ["?", "?", t("cxHelp"), true],
    ];
    fill(this.keybar, keys.filter(([, , , on]) => on).map(([key, shown, label]) => `<button data-key="${esc(key)}" tabindex="-1"><kbd>${esc(shown)}</kbd>${esc(label)}</button>`).join(""));
  }
}

/** The help of the console: every key and what can be typed. */
export function consoleHelpHtml(): string {
  const keys = (rows: [string, string][]) => `<dl class="cx-help">${rows.map(([k, what]) => `<dt>${k.split(" ").map((x) => `<kbd>${esc(x)}</kbd>`).join(" ")}</dt><dd>${esc(what)}</dd>`).join("")}</dl>`;
  const typed = (rows: [string, string][]) => `<dl class="cx-help wide">${rows.map(([k, what]) => `<dt><code>${esc(k)}</code></dt><dd>${esc(what)}</dd>`).join("")}</dl>`;
  return `<div class="legend-card cx-help-card"><button class="close" aria-label="${esc(t("close"))}">✕</button><h2>${esc(t("cxHelp"))}</h2>
    <div class="cx-help-cols"><div>
    <h3>${esc(t("cxHelpMove"))}</h3>${keys([["j k ↓ ↑", t("cxHJk")], ["g G", t("cxHEnds")], ["Space PgDn PgUp", t("cxHPage")], ["1 … 0", t("cxHDigits")], ["h l ← →", t("cxHSides")], ["⏎", t("cxHEnter")], ["J K", t("cxHScroll")], ["Esc", t("cxHEsc")]])}
    <h3>${esc(t("cxHelpDo"))}</h3>${keys([["o", t("cxHOpen")], ["y", t("cxHCopy")], ["e", t("cxHEdit")], ["z", t("cxHSnooze")], ["t", t("cxHTask")], ["M", t("cxHMerge")], ["c", t("copyTaskHint")], ["x", t("cxHMark")], ["s S", t("cxHSort")], ["m", t("viewMapHint")]])}
    </div><div>
    <h3>/ ${esc(t("cxFilter"))}</h3>${typed([["grafana alpha", t("cxHWords")], ["host:alpha", t("cxHField")], ["cpu>50  since<2h", t("cxHFigure")], ["-state:idle", t("cxHNot")], ['"two words"', t("cxHPhrase")]])}<p class="hint">${esc(t("cxHTab"))}</p>
    <h3>: ${esc(t("cxCommand"))}</h3>${typed([[":containers grafana", t("cxHGo")], [":grafana", t("cxHAny")], [":sort cpu desc", t("cxHSortCmd")], [":theme amber", t("cxHTheme")], [":crt", t("cxHCrt")]])}<p class="hint">${esc(t("cxHHistory"))}</p>
    </div></div></div>`;
}
