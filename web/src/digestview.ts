// "Since your last visit": opens by itself when you come back after a while
// and something happened. The last visit is kept in this browser.

import { digestWorthy, type Digest, type Outage } from "../../shared/digest.ts";
import { ago, duration, t, tLevel, tLanDetail } from "./i18n.ts";
import { esc } from "./editor.ts";
import { fill } from "./fill.ts";
import { isPocket } from "./nav.ts";

const KEY = "holonet.lastSeen";
/** Where the stretch of an unread summary outlives the load of a new version. */
const KEPT = "holonet.keptSince";
/** Away for less than this is the same visit. */
const AWAY_MS = 30 * 60_000;
const SHOW = 6;

/** What to do now, over what happened. */
type Headline = { title: string; note: string } | null;

export class DigestView {
  private el: HTMLElement;
  data: Digest | null = null;
  /** Opened at least once since it was loaded. */
  seen = false;
  private onChange: () => void;
  private headline: () => Headline;
  /** Start of the stretch being summed up: the end of the visit before this one. */
  private from: number | null = null;
  /** Not closed yet by whoever it is for. */
  private unread = false;

  constructor(root: HTMLElement, headline: () => Headline, onChange: () => void, dismiss: () => void) {
    this.headline = headline;
    this.onChange = onChange;
    root.insertAdjacentHTML("beforeend", `<section class="digest" role="dialog" hidden></section>`);
    this.el = root.querySelector<HTMLElement>(".digest")!;
    this.el.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest(".close")) dismiss();
    });
    this.arrive();
    document.addEventListener("visibilitychange", () => (document.visibilityState === "visible" ? this.arrive() : this.leave()));
    window.addEventListener("pagehide", () => this.leave());
    // a tab that is never hidden or closed cleanly still leaves a trace
    setInterval(() => document.visibilityState === "visible" && this.leave(), 60_000);
  }

  get open(): boolean {
    return !this.el.hidden;
  }

  /** Chip for the strip, while there is something to go back to. */
  chip(): string {
    return this.data && !this.open ? `<button class="chip since" data-digest>↺ ${esc(t("sinceVisit"))}</button>` : "";
  }

  /** For the page that loads in place of this one. */
  keep(): void {
    if (this.unread && this.from) sessionStorage.setItem(KEPT, String(this.from));
  }

  show(open: boolean): void {
    if (!open && this.open) this.unread = false;
    this.el.hidden = !open;
    if (open) {
      this.seen = true;
      this.render();
    }
    this.onChange();
  }

  render(): void {
    if (this.data && this.open) fill(this.el, digestHtml(this.data, this.headline()));
  }

  private leave(): void {
    localStorage.setItem(KEY, String(Date.now()));
  }

  private arrive(): void {
    const kept = Number(sessionStorage.getItem(KEPT)) || null;
    sessionStorage.removeItem(KEPT);
    const last = kept ?? (Number(localStorage.getItem(KEY)) || null);
    this.leave();
    if (!last || (!kept && Date.now() - last < AWAY_MS)) return;
    this.from = last;
    this.unread = true;
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const res = await fetch(`api/digest?since=${this.from}`);
      if (!res.ok) return;
      const d = (await res.json()) as Digest;
      if (!digestWorthy(d)) return;
      this.data = d;
      this.seen = false;
      // phones show it as a card in their home instead of covering it
      if (isPocket()) this.onChange();
      else this.show(true);
    } catch {
      // the summary is a courtesy: the log is still there
    }
  }
}

const more = (n: number) => (n > SHOW ? `<li class="dim">+${n - SHOW} ${esc(t("more"))}</li>` : "");
const section = (tone: string, title: string, items: string[]) =>
  items.length ? `<h3 class="${tone}">${esc(title)} · ${items.length}</h3><ul>${items.slice(0, SHOW).join("")}${more(items.length)}</ul>` : "";
const where = (host: string | null) => (host ? ` <span class="dim">${esc(host)}</span>` : "");

function outageText(o: Outage): string {
  const name = o.kind === "blockade" ? t("blockade") : o.kind === "tunnel" ? `${t("tunnel")} ${o.subject}` : o.subject;
  const span =
    o.to === null ? `<b class="bad-text">${esc(t("stillDown"))}</b> ${esc(ago(o.from))}`
    : o.from === null ? esc(t("cameBack"))
    : `${esc(t("wasDown"))} ${esc(duration(Math.max(60, (o.to - o.from) / 1000)))}`;
  return `<b>${esc(name)}</b>${o.kind === "container" ? where(o.host) : ""} · ${span}${o.times > 1 ? ` <span class="times">×${o.times}</span>` : ""}`;
}

export function digestHtml(d: Digest, tip: Headline): string {
  const pick = (key: string, inner: string) => `<li data-pick="${esc(key)}" class="link" tabindex="0" role="button">${inner}</li>`;
  const li = (inner: string) => `<li>${inner}</li>`;
  const container = (c: { subject: string; host: string | null }, inner: string) => pick(`c:${c.host}/${c.subject}`, inner);
  return `<button class="close" aria-label="${esc(t("close"))}" title="${esc(t("close"))}">✕</button>
    <h2>${esc(t("sinceVisit"))} <small>${esc(ago(d.from))}</small></h2>
    ${tip ? `<p class="headline link" data-pick="q" tabindex="0" role="button">⛽ <b>${esc(tip.title)}</b><small>${esc(tip.note)}</small></p>` : ""}
    <div class="digest-cols">
    ${section(d.outages.some((o) => o.to === null) ? "bad-text" : "", t("dgOutages"), d.outages.map((o) =>
      o.kind === "container" ? container(o, outageText(o)) : o.kind === "blockade" ? pick("g", outageText(o)) : o.kind === "route" ? li(outageText(o)) : pick(`h:${o.subject}`, outageText(o))))}
    ${section("", t("alerts"), d.alerts.map((a) => {
      const inner = `<span class="lvl lvl-${a.level}">${esc(tLevel(a.level))}</span> ${esc(a.subject)}${where(a.host)} · ${esc(a.resolved ? t("resolved") : t("stillFiring"))}`;
      return a.host && !a.resolved ? pick(`a:${a.host}`, inner) : li(inner);
    }))}
    ${section("", t("dgDone"), d.done.map((s) => li(`${esc(s.subject)} <span class="dim">${esc(s.project)} · ${esc(ago(s.at))}</span>${s.times > 1 ? ` <span class="times">×${s.times}</span>` : ""}`)))}
    ${section("", t("dgDeployed"), d.deployed.map((c) => container(c, `<b>${esc(c.subject)}</b>${where(c.host)} · ${esc(c.detail)}`)))}
    ${section("", t("dgGone"), d.gone.map((c) => li(`${esc(c.subject)}${where(c.host)}`)))}
    ${section("upd", t("updates"), d.updates.map((c) => container(c, `<b>${esc(c.subject)}</b>${where(c.host)} ▲ ${esc(c.detail)}`)))}
    ${section("", t("dgLan"), d.lan.map((x) => li(`<b>${esc(x.subject)}</b> <span class="dim">${esc(tLanDetail(x.detail))}</span>`)))}
    ${section("", t("dgVulnsWorse"), d.vulns.worse.map((c) => container(c, `${esc(c.subject)}${where(c.host)}`)))}
    </div>
    ${d.vulns.better ? `<p class="dim">${esc(t("dgVulnsBetter").replace("{n}", String(d.vulns.better)))}</p>` : ""}`;
}
