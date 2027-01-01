// Merging a pull request from holonet: says what is about to happen, asks for
// a passkey for that very commit, and tells how it went.

import { canMerge } from "../../shared/pulls.ts";
import type { HoloState, MergeRef, Merged, OpenPull } from "../../shared/types.ts";
import { canEdit, mergePull, mergeState } from "./auth.ts";
import { esc } from "./editor.ts";
import { t } from "./i18n.ts";
import { pullAuthor } from "./repos.ts";

interface Target extends Omit<MergeRef, "deleteBranch"> {
  title: string;
  author: string | null;
  fork: boolean;
  url: string;
  deploys: boolean;
  autoDelete: boolean;
}

/** Only on those that can be merged right now, and for who may. */
export function mergeButton(p: OpenPull, st: HoloState): string {
  if (!canEdit() || !canMerge(p, st)) return "";
  const target: Target = { repo: p.repo, number: p.number, head: p.head, base: p.base, autoDelete: p.autoDelete, title: p.title, author: p.author, fork: p.fork, url: p.url, deploys: p.merge === "deploys" };
  return `<button class="btn small" data-merge="${esc(JSON.stringify(target))}">${esc(t("mergeDo"))}</button>`;
}

const BRANCH = { kept: "mergeBranchKept", deleted: "mergeBranchDeleted", stacked: "mergeBranchStacked", moved: "mergeBranchMoved", fork: "mergeBranchFork", failed: "mergeBranchFailed", unknown: "mergeBranchUnknown" } as const;

export class MergeView {
  private dlg: HTMLElement;
  private target: Target | null = null;
  private from: HTMLElement | null = null;
  private deleteBranch = true;
  /** Waiting for the answer... */
  private busy = false;
  /** ...or only looking at how the one on screen goes, which goes on without this. */
  private following = false;
  private done: Merged | null = null;
  private status: { text: string; bad: boolean } | null = null;

  constructor(root: HTMLElement) {
    this.dlg = document.createElement("div");
    this.dlg.className = "legend jobs-dlg";
    this.dlg.hidden = true;
    this.dlg.setAttribute("role", "dialog");
    this.dlg.setAttribute("aria-modal", "true");
    root.append(this.dlg);
    root.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("[data-merge]");
      if (b) this.show(JSON.parse(b.dataset.merge!) as Target, b);
    });
    this.dlg.addEventListener("click", (e) => {
      const el = e.target as HTMLElement;
      if (el === this.dlg || el.closest(".close, [data-cancel]")) return this.close();
      if (el.closest("[data-go]")) void this.merge();
    });
    this.dlg.addEventListener("change", (e) => {
      const box = e.target as HTMLInputElement;
      if (box.name === "branch") this.deleteBranch = box.checked;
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
    // one still on its way keeps the dialog: its answer belongs there
    if (!this.busy) {
      this.target = target;
      this.following = false;
      this.deleteBranch = true;
      this.done = null;
      this.status = null;
    }
    this.from = from;
    this.dlg.hidden = false;
    this.draw();
    this.dlg.querySelector<HTMLElement>("[data-go]:enabled, .close")?.focus();
  }

  private close(): void {
    if (this.dlg.hidden) return;
    this.dlg.hidden = true;
    this.from?.focus();
  }

  private async merge(): Promise<void> {
    const target = this.target;
    if (!target || this.busy || this.following) return;
    const { repo, number, head, base } = target;
    this.busy = true;
    this.status = { text: t("mergeDoing"), bad: false };
    this.draw();
    const result = await mergePull({ repo, number, head, base, deleteBranch: this.deleteBranch });
    this.busy = false;
    if (result.ok && "checking" in result.done) {
      this.following = true;
      this.status = { text: t("mergeChecking"), bad: false };
      this.draw();
      return void this.follow(result.done.checking, target);
    }
    if (result.ok) {
      this.done = result.done as Merged;
      this.status = null;
    } else this.status = { text: result.why === "unconfirmed" ? t("accNotConfirmed") : result.why === "noPasskey" ? t("accNoPasskeyHere") : `${t("mergeFailed")}: ${result.why}`, bad: true };
    this.draw();
    if (!this.dlg.hidden) this.dlg.querySelector<HTMLElement>("[data-go], .close")?.focus();
  }

  /** Until somebody can say how it went, while it is on screen: its row tells it too. */
  private async follow(id: number, target: Target): Promise<void> {
    const gone = () => this.dlg.hidden || this.target !== target;
    if (gone()) return;
    const now = await mergeState(id);
    if (gone()) return;
    if (!now || now.state === "checking") return void window.setTimeout(() => void this.follow(id, target), 3000);
    this.following = false;
    if (now.state === "merged") {
      this.done = { merged: true, branch: now.branch ?? "unknown" };
      this.status = null;
    } else this.status = { text: now.state === "unknown" ? `${t("mergeUnknown")}${now.error ? ` (${now.error})` : ""}` : `${t("mergeFailed")}: ${now.error ?? ""}`, bad: true };
    this.draw();
  }

  private draw(): void {
    const p = this.target!;
    const off = this.busy || this.following ? "disabled" : "";
    const main = this.done
      ? `<p>${esc(t("mergeDone"))} ${esc(t(BRANCH[this.done.branch]))}</p>${p.deploys ? `<p class="hint">${esc(t("mergeDeploying"))}</p>` : ""}`
      : `<p>${esc(t("mergeWhat"))}</p>${p.deploys ? `<p class="warn-text">${esc(t("mergeDeploys"))}</p>` : ""}
        ${p.autoDelete ? `<p class="hint">${esc(t("mergeBranchAuto"))}</p>` : `<label class="check"><input type="checkbox" name="branch" ${this.deleteBranch ? "checked" : ""} ${off}> ${esc(t("mergeBranchToo"))}</label>`}
        <div class="f-actions"><button class="btn primary" data-go ${off}>${esc(t("jobConfirm"))}</button> <button class="btn" data-cancel>${esc(t("vulnCancel"))}</button></div>`;
    this.dlg.innerHTML = `<div class="legend-card"><button class="close" aria-label="${esc(t("close"))}">✕</button><h2>${esc(t("mergeTitle"))}</h2>
      <p><b>${esc(p.title)}</b><br>${esc(t("cxAuthor"))}: ${pullAuthor(p)}<br><a href="${esc(p.url)}" target="_blank" rel="noreferrer">${esc(`${p.repo} #${p.number}`)}</a> · <code>${esc(p.head.slice(0, 7))}</code> → <code>${esc(p.base)}</code></p>${p.fork ? `<p class="warn-text">${esc(t("mergeFork"))}</p>` : ""}${main}
      <p class="f-status${this.status?.bad ? " bad" : ""}" role="status">${esc(this.status?.text ?? "")}</p></div>`;
  }
}
