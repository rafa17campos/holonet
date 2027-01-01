// Jump to anything by name: "/" or Ctrl+K opens it, arrows and Enter choose.

import { hasCves } from "../../shared/fix.ts";
import type { HoloState, SourceKey } from "../../shared/types.ts";
import { searchable, viewOf, viewPage, viewTitle, type ViewId } from "./consoleviews.ts";
import { esc } from "./editor.ts";
import { getLang, t, tFaction, tHostRole, tSessionState, tWhat, worstText } from "./i18n.ts";
import { lanName } from "./landevices.ts";
import { plain, rank } from "./query.ts";
import { pickKey } from "./scene.ts";

interface Entry {
  /** What it opens: a card ("c:…"), or a row of a list ("view:pulls#pr:…"). */
  pick: string;
  name: string;
  sub: string;
  text: string;
  icon: string;
  /** What already happened goes after what there is. */
  past?: boolean;
}

const MAX = 12;
/** In the dialog, which can be scrolled. */
const MANY = 50;

/** The mark of what has no card of its own, by the list that has it; null = those of the list are found by their card. */
const LISTED: Record<ViewId, string | null> = {
  home: null, sessions: null, containers: null, machines: null, cves: null, updates: null, sites: null, lan: null,
  alerts: "⚠", pulls: "⎇", worktrees: "⑂", health: "✚", quotas: "⛽", sources: "◌", log: "≡",
};

/** The console asks for them at every key: they are the same until there is new data. */
const made = new WeakMap<HoloState, { lang: string; entries: Entry[] }>();

export function searchEntries(st: HoloState): Entry[] {
  const lang = getLang();
  const kept = made.get(st);
  if (kept?.lang === lang) return kept.entries;
  const entries = makeEntries(st);
  made.set(st, { lang, entries });
  return entries;
}

function makeEntries(st: HoloState): Entry[] {
  const out: Entry[] = [];
  const add = (icon: string, pick: string, name: string, sub: string, extra = "") => out.push({ icon, pick, name, sub, text: plain(`${name} ${sub} ${extra}`) });
  for (const h of st.hosts) add("◉", pickKey({ type: "host", id: h.id }), h.id, tHostRole(h.id));
  for (const s of st.sessions) add("✦", pickKey({ type: "session", session: s }), s.name, `${s.project} · ${s.host} · ${tSessionState(s.state)}`, `${s.mission ?? ""} ${s.lastPrompt ?? ""} ${s.pr ? `#${s.pr.number}` : ""}`);
  for (const c of st.hosts.flatMap((h) => h.containers)) {
    const cve = hasCves(c) ? `cve ${c.vulns?.exploited ? "kev" : ""} ${worstText(c)}` : "";
    add("▣", pickKey({ type: "container", container: c }), c.name, `${c.host} · ${c.image}${c.tag ? `:${c.tag}` : ""}`, `${tFaction(c.faction)} ${c.stack ?? ""} ${cve}`);
  }
  for (const r of st.routes) add("⌁", pickKey({ type: "route", route: r }), r.url.replace(/^https?:\/\//, ""), r.host);
  for (const d of st.lan) add("⌂", pickKey({ type: "lan", device: d }), lanName(d), `${tWhat(d.what, d.brand)} · ${d.ip}`, `${d.mac} ${d.maker ?? ""} ${d.names.join(" ")} ${d.note ?? ""}`);
  for (const [id, icon] of Object.entries(LISTED) as [ViewId, string | null][]) {
    if (!icon) continue;
    const past = id === "log";
    const seen = new Set<string>();
    const { columns, rows } = viewOf(id, st);
    for (const r of rows) {
      const name = (r.cells.name ?? r.cells.event).text;
      // the same thing happening again: the last time will do
      const what = r.key.replace(/^e:\d+:/, "");
      if (past && seen.has(what)) continue;
      seen.add(what);
      // a column without a name is a mark for the eyes
      const sub = columns.filter((k) => k.label && !k.hidden && k.id !== "name" && k.id !== "event").map((k) => r.cells[k.id]?.text.trim()).filter(Boolean).join(" · ");
      // there is nothing to see of a source that is not set up
      if (id === "sources" && st.sources[r.key.slice(4) as SourceKey].off) continue;
      out.push({ icon, pick: viewPage(id, r.key), name, sub, text: plain(`${viewTitle(id)} ${searchable(r).text}`), past });
    }
  }
  return out;
}

/** Every word must be there; names that start with the query go first, then names that contain it. */
export function searchFor(entries: Entry[], query: string, max = MAX): Entry[] {
  const q = plain(query.trim());
  if (!q) return entries.slice(0, MAX);
  const words = q.split(/\s+/);
  const order = (e: Entry) => rank(e.name, q) + (e.past ? 3 : 0);
  return entries.filter((e) => words.every((w) => e.text.includes(w))).sort((a, b) => order(a) - order(b)).slice(0, max);
}

export class Search {
  private el: HTMLElement;
  private input: HTMLInputElement;
  private list: HTMLElement;
  private entries: Entry[] = [];
  private found: Entry[] = [];
  private at = 0;
  private back: HTMLElement | null = null;

  /** `dismiss` is asked to close it when nothing was chosen (phones go back a page). */
  constructor(root: HTMLElement, state: () => HoloState | null, choose: (pick: string) => void, dismiss: () => void) {
    root.insertAdjacentHTML(
      "beforeend",
      `<div class="search" role="dialog" aria-modal="true" hidden><div class="search-card">
        <input type="text" role="combobox" aria-expanded="true" aria-controls="search-list" autocomplete="off" spellcheck="false"><button class="close">✕</button>
        <ul id="search-list" role="listbox"></ul></div></div>`,
    );
    this.el = root.querySelector<HTMLElement>(".search")!;
    this.input = this.el.querySelector("input")!;
    this.list = this.el.querySelector("ul")!;
    const go = (i: number) => {
      const e = this.found[i];
      if (!e) return;
      this.close();
      choose(e.pick);
    };
    document.addEventListener("keydown", (e) => {
      const typing = (e.target as HTMLElement).closest?.("input, textarea, select");
      if ((e.key === "/" && !typing && !e.ctrlKey && !e.metaKey) || (e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        this.open(state());
      }
    });
    this.input.addEventListener("input", () => {
      this.at = 0;
      this.render();
    });
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        dismiss();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const n = this.found.length || 1;
        this.at = (this.at + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        this.render();
      } else if (e.key === "Enter") {
        e.preventDefault();
        go(this.at);
      } else if (e.key === "Tab") e.preventDefault(); // the field is the only stop
    });
    this.el.addEventListener("click", (e) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>("[data-i]");
      if (li) go(Number(li.dataset.i));
      else if (e.target === this.el || (e.target as HTMLElement).closest(".close")) dismiss();
    });
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  open(st: HoloState | null): void {
    if (!st) return;
    this.entries = searchEntries(st);
    this.back = document.activeElement as HTMLElement | null;
    this.el.hidden = false;
    this.input.value = "";
    this.input.placeholder = t("searchHint");
    this.input.setAttribute("aria-label", t("search"));
    this.el.querySelector(".close")!.setAttribute("aria-label", t("close"));
    this.at = 0;
    this.render();
    this.input.focus();
  }

  close(): void {
    this.el.hidden = true;
    this.back?.focus();
  }

  private render(): void {
    const all = searchFor(this.entries, this.input.value, Infinity);
    this.found = all.slice(0, this.input.value.trim() ? MANY : MAX);
    this.list.innerHTML = this.found.length
      ? this.found.map((e, i) => `<li data-i="${i}" id="sr-${i}" role="option" aria-selected="${i === this.at}" class="${i === this.at ? "on" : ""}"><i>${e.icon}</i><span><strong>${esc(e.name)}</strong><small>${esc(e.sub)}</small></span></li>`).join("") + (all.length > this.found.length ? `<li class="none">${esc(t("searchMore").replace("{n}", String(all.length - this.found.length)))}</li>` : "")
      : `<li class="none">${esc(t("searchNone"))}</li>`;
    this.input.setAttribute("aria-activedescendant", this.found.length ? `sr-${this.at}` : "");
    this.list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }
}
