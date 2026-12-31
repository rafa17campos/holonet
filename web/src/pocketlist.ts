// Phones: the lists of the console (consoleviews.ts) as full-screen pages, with
// every column of a row in words under its name and a field to filter them.
// Their page is "view:<list>", or "view:<list>#<row>" to land on one of them.

import type { HoloState } from "../../shared/types.ts";
import { VIEWS, columnOf, searchable, viewOf, viewTitle, type Column, type Row, type View, type ViewId } from "./consoleviews.ts";
import { esc } from "./editor.ts";
import { fill } from "./fill.ts";
import { t } from "./i18n.ts";
import { matches, parseQuery } from "./query.ts";

/** What means nothing without the name of its column. */
const NAMED = new Set(["critical", "patched", "high", "cve", "stack", "cpu", "ram", "disk", "containers", "uptime", "http", "checked", "since", "seen", "resets", "read", "from", "to", "branch", "path", "author", "updated", "presence"]);

export function parseView(page: string | null): { id: ViewId; key: string | null } | null {
  if (!page?.startsWith("view:")) return null;
  const cut = page.indexOf("#");
  const id = page.slice(5, cut < 0 ? undefined : cut);
  return (VIEWS as readonly string[]).includes(id) ? { id: id as ViewId, key: cut < 0 ? null : page.slice(cut + 1) } : null;
}

export class PocketList {
  readonly el: HTMLElement;
  private input: HTMLInputElement;
  private count: HTMLElement;
  private list: HTMLElement;
  private id: ViewId | null = null;
  private key: string | null = null;
  private filters = new Map<ViewId, string>();
  private state: () => HoloState | null;

  constructor(panel: HTMLElement, state: () => HoloState | null) {
    this.state = state;
    panel.insertAdjacentHTML(
      "beforeend",
      `<section class="pk-view"><form class="pk-filter" role="search"><input type="search" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"><output></output></form><div class="pk-rows"></div></section>`,
    );
    this.el = panel.querySelector<HTMLElement>(".pk-view")!;
    this.input = this.el.querySelector("input")!;
    this.count = this.el.querySelector("output")!;
    this.list = this.el.querySelector<HTMLElement>(".pk-rows")!;
    this.input.addEventListener("input", () => {
      if (this.id) this.filters.set(this.id, this.input.value);
      this.render();
      this.el.scrollTop = 0;
    });
    // Enter only puts the phone's keyboard away
    this.el.querySelector("form")!.addEventListener("submit", (e) => {
      e.preventDefault();
      this.input.blur();
    });
  }

  /** `fresh`: come to anew, not back from one of its cards, which keeps what was typed. */
  show(page: string | null, fresh: boolean): void {
    const to = parseView(page);
    this.id = to?.id ?? null;
    this.key = to?.key ?? null;
    if (!to) return;
    if (fresh) this.filters.delete(to.id);
    this.input.value = this.filters.get(to.id) ?? "";
    this.render();
  }

  /** Brings the row the page is about into view; false when the page is about the whole list. */
  reveal(): boolean {
    const row = this.key === null ? null : this.list.querySelector<HTMLElement>(".found");
    row?.scrollIntoView({ block: "center" });
    return row !== null;
  }

  render(): void {
    const st = this.state();
    if (!this.id || !st) return;
    const v = viewOf(this.id, st);
    const terms = parseQuery(this.input.value, (name) => columnOf(v.columns, name));
    const rows = terms.length ? v.rows.filter((r) => matches(searchable(r), terms)) : v.rows;
    this.input.placeholder = `${t("cxFilter")}…`;
    this.input.setAttribute("aria-label", `${t("cxFilter")}: ${viewTitle(this.id)}`);
    this.count.textContent = terms.length ? `${rows.length}/${v.rows.length}` : String(v.rows.length);
    const html = rows.length ? `<ul class="list">${rows.map((r) => this.row(r, v)).join("")}</ul>` : `<p class="empty">${esc(v.rows.length ? t("cxNoMatch") : v.empty)}</p>`;
    fill(this.list, `${v.note ? `<p class="summary">${v.note}</p>` : ""}${html}`);
  }

  private row(r: Row, v: View): string {
    const said = (c: Column) => {
      const cell = r.cells[c.id];
      if (!cell || c.id === "name" || c.id === "event") return "";
      // a dash, or a count of nothing, is a gap to fill in a table and noise here
      if (!cell.text.trim() || cell.text === "—" || (NAMED.has(c.id) && cell.text === "0")) return "";
      return NAMED.has(c.id) ? `<span><i>${esc(c.label)}</i> ${cell.html}</span>` : `<span class="c-${c.id}">${cell.html}</span>`;
    };
    const name = (r.cells.name ?? r.cells.event)?.html ?? "";
    // a card says it all when there is one; without it, what it leads to is a link
    const title = !r.pick && r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noreferrer">${name}</a>` : name;
    const inner = `<div class="grow"><strong>${title}</strong><small>${v.columns.map(said).filter(Boolean).join(" · ")}</small></div>${this.id === "containers" ? "" : (r.acts ?? "")}`;
    const cls = `row pk-row t-${r.tone || "none"}${r.key === this.key ? " found" : ""}`;
    return r.pick
      ? `<li class="${cls}" data-key="${esc(r.key)}" data-pick="${esc(r.pick)}" tabindex="0" role="button">${inner}</li>`
      : `<li class="${cls} plain" data-key="${esc(r.key)}">${inner}</li>`;
  }
}
