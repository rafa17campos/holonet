// Open pull requests and forgotten git worktrees: the words both the panel and
// the text mode use for them.

import type { HoloState, OpenPull, PullRequest, Worktree } from "../../shared/types.ts";
import { isReady, waitingPulls } from "../../shared/pulls.ts";
import { esc } from "./editor.ts";
import { ago, getLang, t } from "./i18n.ts";
import { mergeButton } from "./mergeview.ts";

/** Forgotten worktrees are worth a chip from here on. */
const CHIP_MB = 5 * 1024;

export const spareMb = (list: Worktree[]) => list.reduce((sum, w) => sum + (w.spare ? w.mb : 0), 0);
export const worktreesChip = (st: HoloState): string | null => (spareMb(st.worktrees) >= CHIP_MB ? `<b>${esc(size(spareMb(st.worktrees)))}</b> ${esc(t("wtChip"))}` : null);

export const size = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toLocaleString(getLang(), { maximumFractionDigits: 1 })} GB` : `${mb} MB`);
const state = (p: PullRequest) => (p.state ? t(({ open: "prOpen", draft: "prDraft", merged: "prMerged", closed: "prClosed" } as const)[p.state]) : "");

export const checksHtml = (checks: PullRequest["checks"]) =>
  checks ? `<span class="${checks === "fail" ? "bad-text" : checks === "ok" ? "pr-ok" : ""}">${esc(t(({ ok: "checksOk", fail: "checksFail", pending: "checksPending" } as const)[checks]))}</span>` : "";

export const pullLink = (p: { url: string; number: number }, text = `#${p.number}`) => `<a href="${esc(p.url)}" target="_blank" rel="noreferrer">${esc(text)}</a>`;

export function pullsChip(st: HoloState): string | null {
  const n = waitingPulls(st).length;
  return n ? `<b>${n}</b> ${esc(t(n === 1 ? "pullWaits" : "pullWaitsN"))}` : null;
}

/** "alice · from a fork": who wrote it, to be seen before merging it. */
export const pullAuthor = (p: Pick<OpenPull, "author" | "fork">) => `${esc(p.author ?? t("prNoAuthor"))}${p.fork ? ` · <span class="warn-text">${esc(t("prFork"))}</span>` : ""}`;

/** "draft · checks red · has conflicts", what is known of it. */
export const pullNotes = (p: OpenPull): string[] => [p.draft ? esc(t("prDraft")) : "", checksHtml(p.checks), p.conflict ? `<span class="bad-text">${esc(t("pullConflict"))}</span>` : "", p.merging ? esc(t("pullMerging")) : isReady(p) ? `<span class="warn-text">${esc(t("pullReady"))}</span>` : ""].filter(Boolean);

export const worktreeName = (w: Worktree) => w.title ?? w.branch ?? w.path.split("/").pop()!;

/** Why it is still there, or what became of its pull request. */
export function worktreeNotes(w: Worktree): string[] {
  return [
    w.pr ? `PR ${pullLink(w.pr)} <span class="pr-${w.pr.state}">${esc(state(w.pr))}</span>` : w.prUnknown ? esc(t("wtPrUnknown")) : "",
    w.session ? esc(t("wtLive")) : "",
    w.dirty ? `<span class="warn-text">${esc(t("wtDirty").replace("{n}", String(w.dirty)))}</span>` : "",
    w.own ? `<span class="warn-text">${esc(w.own === 1 ? t("wtOwn1") : t("wtOwn").replace("{n}", String(w.own)))}</span>` : "",
    w.locked ? esc(t("wtLocked")) : "",
    w.usedAt ? esc(`${t("wtUsed")} ${ago(w.usedAt)}`) : "",
  ].filter(Boolean);
}

const pullRow = (p: OpenPull, st: HoloState) => `<li class="row plain" data-key="${esc(`pr:${p.url}`)}"><i class="state ${p.checks === "fail" || p.conflict ? "crit" : p.checks === "pending" || isReady(p) ? "high" : p.checks === "ok" ? "ok" : "idle"}"></i>
  <div class="grow"><strong>${pullLink(p, p.title)}</strong><small>${[esc(`${p.repo.split("/")[1]} #${p.number}`), pullAuthor(p), ...pullNotes(p), esc(ago(p.updatedAt))].join(" · ")}</small></div>${mergeButton(p, st)}</li>`;

export const pullsHtml = (st: HoloState): string => (st.pulls.length ? `<h3 data-section="pulls">${esc(t("pullsTitle"))} · ${st.pulls.length}</h3><ul class="list compact">${st.pulls.map((p) => pullRow(p, st)).join("")}</ul>` : "");

const worktreeRow = (w: Worktree) => {
  const inner = `<i class="state ${w.spare ? "high" : "ok"}"></i>
    <div class="grow"><strong>${esc(worktreeName(w))}</strong><small title="${esc(w.path)}">${[esc(w.repo), ...(w.title ? [esc(w.branch ?? t("wtNoBranch"))] : []), ...worktreeNotes(w)].join(" · ")}</small><small class="phone-only">${esc(w.path)}</small></div><span class="wt-size">${esc(size(w.mb))}</span>`;
  const key = `data-key="${esc(`wt:${w.path}`)}"`;
  return w.session ? `<li class="row" ${key} data-pick="${esc(`s:${w.session}`)}" tabindex="0" role="button">${inner}</li>` : `<li class="row plain" ${key}>${inner}</li>`;
};

const open = new Set<string>();
document.addEventListener("toggle", (e) => {
  const d = e.target as HTMLDetailsElement;
  if (d.matches?.("details[data-wt]")) open[d.open ? "add" : "delete"](d.dataset.wt!);
}, true);

/** Unfolds both groups: somebody is looking for one of them. */
export const unfoldWorktrees = () => void (open.add("spare"), open.add("rest"));

/** The ones to delete and the rest, each folded with its size. */
export function worktreesHtml(st: HoloState): string {
  if (!st.worktrees.length) return "";
  const group = (id: string, title: string, list: Worktree[]) =>
    list.length ? `<details class="wt" data-wt="${id}" ${open.has(id) ? "open" : ""}><summary>${esc(title)} · ${list.length} · ${esc(size(list.reduce((n, w) => n + w.mb, 0)))}</summary><ul class="list compact">${list.map(worktreeRow).join("")}</ul></details>` : "";
  return `<h3 data-section="worktrees">${esc(t("wtTitle"))}</h3>
    ${group("spare", t("wtSpare"), st.worktrees.filter((w) => w.spare))}
    ${group("rest", t("wtRest"), st.worktrees.filter((w) => !w.spare))}`;
}
