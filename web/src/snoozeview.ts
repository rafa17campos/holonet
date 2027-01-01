// "Put off": a small dialog to leave an alert or an update for later, and the
// list of what was put off. The server takes them out of the state, so no view
// has to know about it.

import type { Alert, Container, Snoozed, SnoozeFor } from "../../shared/types.ts";
import { SNOOZE_DAYS } from "../../shared/types.ts";
import { canEdit, writeFetch } from "./auth.ts";
import { esc } from "./editor.ts";
import { ago, getLang, t } from "./i18n.ts";

interface Target {
  key: string;
  name: string;
  /** The open end it can have, besides a date. */
  open: "version" | "resolved" | null;
}

const button = (x: Target) => (canEdit() ? `<button class="btn small" data-snooze="${esc(JSON.stringify(x))}" title="${esc(t("snooze"))}" aria-label="${esc(t("snooze"))}">☾<span class="lbl"> ${esc(t("snooze"))}</span></button>` : "");
export const snoozeAlert = (a: Alert) => button({ key: `alert:${a.id}`, name: a.host ? `${a.name} · ${a.host}` : a.name, open: "resolved" });
export const snoozeUpdate = (c: Container) =>
  c.update ? button({ key: `update:${c.host}/${c.name}`, name: `${c.name} ▲ ${c.update.tag === "digest" ? t("digest") : c.update.tag} · ${c.host}`, open: c.update.tag === "digest" ? null : "version" }) : "";

export const putOffUntil = (s: Snoozed) =>
  s.until === null
    ? t(s.kind === "alert" ? "snoozeResolved" : "snoozeVersion")
    : t("snoozeUntil").replace("{d}", new Date(s.until).toLocaleDateString(getLang(), { day: "numeric", month: "short" }));

export const wakeButton = (s: Snoozed) => (canEdit() ? `<button class="btn small" data-wake="${esc(s.key)}">${esc(t("snoozeEnd"))}</button>` : "");

function row(s: Snoozed): string {
  const what = s.kind === "alert" ? s.subject : `${s.subject} ▲ ${s.detail === "digest" ? t("digest") : s.detail}`;
  return `<li class="row" data-key="${esc(`put:${s.key}`)}"><i class="state pending"></i><div class="grow"><strong>${esc(what)}</strong>
    <small>${esc([s.host, putOffUntil(s), s.reason, `${s.user}, ${ago(s.at)}`].filter(Boolean).join(" · "))}</small></div>
    ${wakeButton(s)}</li>`;
}

let listOpen = false;
/** Somebody is looking for one of them. */
export const unfoldSnoozed = () => void (listOpen = true);

/** Everything put off, folded: out of the way, but never out of reach. */
export const snoozedHtml = (list: Snoozed[]) =>
  list.length ? `<details class="h-ok snoozed" ${listOpen ? "open" : ""}><summary>☾ ${list.length} ${esc(t("snoozedTitle"))}</summary><ul class="list compact">${list.map(row).join("")}</ul></details>` : "";

/** The update of one container, when it was put off. */
export function snoozedUpdate(list: Snoozed[], c: Container): string {
  const s = list.find((x) => x.key === `update:${c.host}/${c.name}`);
  return s ? `<ul class="list compact snoozed">${row(s)}</ul>` : "";
}

export class SnoozeView {
  private dlg: HTMLElement;
  private target: Target | null = null;
  private from: HTMLElement | null = null;

  constructor(root: HTMLElement) {
    this.dlg = document.createElement("div");
    this.dlg.className = "legend jobs-dlg";
    this.dlg.hidden = true;
    this.dlg.setAttribute("role", "dialog");
    this.dlg.setAttribute("aria-modal", "true");
    root.append(this.dlg);
    root.addEventListener("toggle", (e) => {
      const d = e.target as HTMLElement;
      if (d.matches?.("details.snoozed")) listOpen = (d as HTMLDetailsElement).open;
    }, true);
    root.addEventListener("click", (e) => {
      const el = e.target as HTMLElement;
      const b = el.closest<HTMLElement>("[data-snooze]");
      if (b) return this.show(JSON.parse(b.dataset.snooze!) as Target, b);
      const w = el.closest<HTMLButtonElement>("[data-wake]");
      if (w) void this.wake(w);
    });
    this.dlg.addEventListener("click", (e) => {
      const el = e.target as HTMLElement;
      if (el === this.dlg || el.closest(".close, [data-cancel]")) return this.close();
      if (el.closest("[data-save]")) void this.save();
    });
    // before the panel's own Escape, which would close what is underneath
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || this.dlg.hidden) return;
      e.stopImmediatePropagation();
      this.close();
    }, true);
    window.addEventListener("popstate", () => this.close());
  }

  private show(target: Target, from: HTMLElement): void {
    this.target = target;
    this.from = from;
    const days = { "1d": "snooze1d", "1w": "snooze1w", "1m": "snooze1m", "3m": "snooze3m" } as const;
    const options: [SnoozeFor, string][] = (Object.keys(SNOOZE_DAYS) as (keyof typeof SNOOZE_DAYS)[]).map((k) => [k, t(days[k])]);
    if (target.open) options.unshift([target.open, t(target.open === "version" ? "snoozeVersion" : "snoozeResolved")]);
    this.dlg.innerHTML = `<div class="legend-card"><button class="close" aria-label="${esc(t("close"))}">✕</button><h2>${esc(t("snooze"))}</h2>
      <p><b>${esc(target.name)}</b></p>
      <div class="vexform">
        <label>${esc(t("snoozeFor"))}<select name="for">${options.map(([v, text]) => `<option value="${v}">${esc(text)}</option>`).join("")}</select></label>
        <label>${esc(t("snoozeWhy"))}<textarea name="reason" maxlength="200" rows="2"></textarea></label>
        <div class="f-actions"><button class="btn primary" data-save>${esc(t("snooze"))}</button><button class="btn" data-cancel>${esc(t("vulnCancel"))}</button></div>
      </div>
      <p class="hint">${esc(t("snoozeHint"))}</p>
      <p class="f-status bad" role="status"></p></div>`;
    this.dlg.hidden = false;
    this.dlg.querySelector("select")!.focus();
  }

  private close(): void {
    if (this.dlg.hidden) return;
    this.dlg.hidden = true;
    this.from?.focus();
  }

  private async send(method: "POST" | "DELETE", body: unknown): Promise<string | null> {
    try {
      const res = await writeFetch("api/snooze", { method, headers: { "Content-Type": "application/json", "X-Holonet-Write": "1" }, body: JSON.stringify(body) });
      return res.ok ? null : (((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
    } catch (err) {
      return (err as Error).message;
    }
  }

  private async save(): Promise<void> {
    if (!this.target) return;
    const save = this.dlg.querySelector<HTMLButtonElement>("[data-save]")!;
    save.disabled = true;
    const error = await this.send("POST", { key: this.target.key, for: this.dlg.querySelector<HTMLSelectElement>("[name=for]")!.value, reason: this.dlg.querySelector<HTMLTextAreaElement>("[name=reason]")!.value });
    save.disabled = false;
    // the stream brings the new state by itself
    if (!error) return this.close();
    this.dlg.querySelector(".f-status")!.textContent = `${t("saveError")}: ${error}`;
  }

  private async wake(b: HTMLButtonElement): Promise<void> {
    b.disabled = true;
    const error = await this.send("DELETE", { key: b.dataset.wake });
    if (!error) return;
    b.disabled = false;
    b.title = error;
    b.textContent = t("saveError");
  }
}
