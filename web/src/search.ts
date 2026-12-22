// Jump to anything by name: "/" or Ctrl+K opens it, arrows and Enter choose.

import type { HoloState } from "../../shared/types.ts";
import { esc } from "./editor.ts";
import { t, tFaction, tHostRole, tSessionState, tWhat } from "./i18n.ts";
import { lanName } from "./landevices.ts";
import { pickKey } from "./scene.ts";

interface Entry {
  pick: string;
  name: string;
  sub: string;
  text: string;
}

const MAX = 12;
/** Lower case and without accents. */
export const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function searchEntries(st: HoloState): Entry[] {
  const out: Entry[] = [];
  const add = (pick: string, name: string, sub: string, extra = "") => out.push({ pick, name, sub, text: plain(`${name} ${sub} ${extra}`) });
  for (const h of st.hosts) add(pickKey({ type: "host", id: h.id }), h.id, tHostRole(h.id));
  for (const s of st.sessions) add(pickKey({ type: "session", session: s }), s.name, `${s.project} · ${s.host} · ${tSessionState(s.state)}`, `${s.mission ?? ""} ${s.lastPrompt ?? ""} ${s.pr ? `#${s.pr.number}` : ""}`);
  for (const c of st.hosts.flatMap((h) => h.containers)) add(pickKey({ type: "container", container: c }), c.name, `${c.host} · ${c.image}${c.tag ? `:${c.tag}` : ""}`, `${tFaction(c.faction)} ${c.stack ?? ""}`);
  for (const r of st.routes) add(pickKey({ type: "route", route: r }), r.url.replace(/^https?:\/\//, ""), r.host);
  for (const d of st.lan) add(pickKey({ type: "lan", device: d }), lanName(d), `${tWhat(d.what, d.brand)} · ${d.ip}`, `${d.mac} ${d.maker ?? ""} ${d.names.join(" ")} ${d.note ?? ""}`);
  return out;
}

/** Every word must be there; names that start with the query go first, then names that contain it. */
export function searchFor(entries: Entry[], query: string): Entry[] {
  const q = plain(query.trim());
  if (!q) return entries.slice(0, MAX);
  const words = q.split(/\s+/);
  const rank = (e: Entry) => {
    const n = plain(e.name);
    return n.startsWith(q) ? 0 : n.includes(q) ? 1 : 2;
  };
  return entries.filter((e) => words.every((w) => e.text.includes(w))).sort((a, b) => rank(a) - rank(b)).slice(0, MAX);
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
    this.found = searchFor(this.entries, this.input.value);
    const icon: Record<string, string> = { h: "◉", s: "✦", c: "▣", r: "⌁", l: "⌂" };
    this.list.innerHTML = this.found.length
      ? this.found.map((e, i) => `<li data-i="${i}" id="sr-${i}" role="option" aria-selected="${i === this.at}" class="${i === this.at ? "on" : ""}"><i>${icon[e.pick[0]] ?? ""}</i><span><strong>${esc(e.name)}</strong><small>${esc(e.sub)}</small></span></li>`).join("")
      : `<li class="none">${esc(t("searchNone"))}</li>`;
    this.input.setAttribute("aria-activedescendant", this.found.length ? `sr-${this.at}` : "");
    this.list.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  }
}
