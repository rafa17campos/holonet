// "Hand to Claude": says what will happen, asks for a passkey, and follows the
// session it opens. The page only names the thing; the server looks up the
// facts and the launcher writes the prompt.

import type { Job, JobTask, PasskeyHere } from "../../shared/types.ts";
import { closeJob, getJobs, launchJob } from "./auth.ts";
import { esc } from "./editor.ts";
import { ago, t, tNoPasskeyHere, tSessionState } from "./i18n.ts";

export class JobsView {
  private dlg: HTMLElement;
  private task: JobTask | null = null;
  private jobs: Job[] = [];
  private passkey: PasskeyHere | null = null;
  private ready = false;
  private opened: number | null = null;
  private status: { text: string; bad: boolean } | null = null;
  private busy = false;
  private timer = 0;
  private from: HTMLElement | null = null;

  constructor(root: HTMLElement) {
    this.dlg = document.createElement("div");
    this.dlg.className = "legend jobs-dlg";
    this.dlg.hidden = true;
    this.dlg.setAttribute("role", "dialog");
    this.dlg.setAttribute("aria-modal", "true");
    root.append(this.dlg);
    root.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-job]");
      if (b) void this.show(b.dataset.job ? (JSON.parse(b.dataset.job) as JobTask) : null, b);
    });
    this.dlg.addEventListener("click", (e) => {
      const el = e.target as HTMLElement;
      if (el === this.dlg || el.closest(".close")) return this.close();
      if (el.closest("[data-launch]")) return void this.launch();
      const end = el.closest<HTMLElement>("[data-end]");
      if (end) void this.end(Number(end.dataset.end));
    });
    // before the panel's own Escape, which would close what is underneath
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || this.dlg.hidden) return;
      e.stopImmediatePropagation();
      this.close();
    }, true);
    window.addEventListener("popstate", () => this.close());
  }

  /** The dialog for a task, or with only the list of the ones given. */
  async show(task: JobTask | null, from: HTMLElement): Promise<void> {
    this.task = task;
    this.from = from;
    this.opened = null;
    this.status = null;
    this.dlg.hidden = false;
    this.draw();
    await this.load();
    this.dlg.querySelector<HTMLElement>("[data-launch], .close")?.focus();
  }

  private close(): void {
    if (this.dlg.hidden) return;
    this.dlg.hidden = true;
    clearTimeout(this.timer);
    this.from?.focus();
  }

  /** The state of the sessions moves on its own: look again while this is open. */
  private async load(): Promise<void> {
    clearTimeout(this.timer);
    const got = await getJobs();
    if (this.dlg.hidden) return;
    if (got) {
      this.jobs = got.jobs;
      this.passkey = got.passkey;
      this.ready = got.ready;
    } else this.status = { text: t("loginOffline"), bad: true };
    if (!this.busy) this.draw();
    this.timer = window.setTimeout(() => void this.load(), this.opened ? 2000 : 5000);
  }

  private async launch(): Promise<void> {
    if (!this.task || this.busy) return;
    this.busy = true;
    this.status = { text: t("jobOpening"), bad: false };
    this.draw();
    const result = await launchJob(this.task);
    this.busy = false;
    if (result.ok) {
      this.opened = result.job.id;
      this.status = null;
    } else this.status = { text: result.why === "unconfirmed" ? t("accNotConfirmed") : result.why === "noPasskey" ? t("accNoPasskeyHere") : `${t("jobFailed")}: ${result.why}`, bad: true };
    await this.load();
  }

  private async end(id: number): Promise<void> {
    const jobs = await closeJob(id);
    if (jobs) this.jobs = jobs;
    else this.status = { text: t("jobNotClosed"), bad: true };
    this.draw();
  }

  private name(kind: JobTask["kind"], subject: string): string {
    return `${t(kind === "alert" ? "jobAlert" : kind === "container" ? "jobContainer" : "jobUpdates")}${subject ? ` · ${subject}` : ""}`;
  }

  private row(j: Job): string {
    const live = j.status === "open";
    const state = live && j.state ? tSessionState(j.state) : t(({ open: "jobStarting", starting: "jobStarting", checking: "jobChecking", failed: "jobFailed", unknown: "jobUnknown", closed: "jobClosed", ended: "jobEnded" } as const)[j.status]);
    return `<li><div class="grow"><strong>#${j.id} ${esc(this.name(j.kind, j.subject))}</strong><small${j.status === "failed" || j.status === "unknown" ? ' class="bad-text"' : ""}>${esc(state)}${j.error && j.status !== "checking" ? `: ${esc(j.error)}` : ""} · ${esc(ago(j.at))}</small></div>
      ${j.url ? `<a class="btn small" href="${esc(j.url)}" target="_blank" rel="noreferrer">${esc(t("jobOpen"))}</a>` : ""}${live ? `<button class="btn small" data-end="${j.id}">${esc(t("accClose"))}</button>` : ""}</li>`;
  }

  private draw(): void {
    const task = this.task;
    const subject = !task || task.kind === "updates" ? "" : task.kind === "alert" ? task.host : `${task.host}/${task.name}`;
    const same = task && this.jobs.find((j) => j.kind === task.kind && j.subject === subject && (j.status === "open" || j.status === "starting" || j.status === "checking"));
    const main = !task || this.opened
      ? ""
      : same && !this.busy
        ? `<p>${esc(t("jobAlready"))}</p>`
        : !this.passkey?.usable
          ? `<p class="hint">${esc(this.passkey?.elsewhere.length ? `${t("jobPasskeyEach")} ${tNoPasskeyHere(this.passkey)}` : t("jobNeedsPasskey"))}</p>`
          : !this.ready
            ? `<p class="hint">${esc(t("jobNoLauncher"))}</p>`
            : `<p>${esc(t("jobWhat"))}</p><button class="btn primary" data-launch ${this.busy ? "disabled" : ""}>${esc(t("jobConfirm"))}</button>`;
    const mine = this.jobs.find((j) => j.id === this.opened);
    const how = !mine
      ? ""
      : mine.status === "checking"
        ? `<p>${esc(t("jobCheckingLong"))}</p>`
        : mine.status === "failed" || mine.status === "unknown"
          ? `<p class="bad-text">${esc(t(mine.status === "failed" ? "jobFailed" : "jobUnknown"))}${mine.error ? `: ${esc(mine.error)}` : ""}</p>`
          : `<p>${esc(t("jobDone"))}</p>${mine.url ? `<a class="btn primary" href="${esc(mine.url)}" target="_blank" rel="noreferrer">${esc(t("jobOpen"))}</a>` : `<p class="hint">${esc(t("jobStarting"))}</p>`}`;
    this.dlg.innerHTML = `<div class="legend-card"><button class="close" aria-label="${esc(t("close"))}">✕</button><h2>${esc(t("jobTitle"))}</h2>
      ${task ? `<p><b>${esc(this.name(task.kind, subject))}</b></p>` : ""}${main}
      ${how}
      <p class="f-status${this.status?.bad ? " bad" : ""}" role="status">${esc(this.status?.text ?? "")}</p>
      ${this.jobs.length ? `<h3>${esc(t("jobRecent"))}</h3><ul>${this.jobs.slice(0, 8).map((j) => this.row(j)).join("")}</ul>` : task ? "" : `<p class="hint">${esc(t("jobNone"))}</p>`}</div>`;
  }
}
