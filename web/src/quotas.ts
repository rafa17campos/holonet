// What is spent of the plans of Claude, Codex and Antigravity: the words and the
// bars the panel, the phone and the text mode share.

import { fuelOf, lowQuotas, nextJob, quotaLevel, quotaPace } from "../../shared/quotas.ts";
import type { HoloState, Quota, QuotaLimit, QuotaTool } from "../../shared/types.ts";
import { esc } from "./editor.ts";
import { ago, duration, t } from "./i18n.ts";

const NAME: Record<QuotaTool, string> = { claude: "Claude", codex: "Codex", agy: "Antigravity" };
export const quotaName = (q: Quota, l?: { scope: string | null }) => `${NAME[q.tool]}${l?.scope ? ` · ${l.scope}` : ""}`;
/** "5 h", "week"; anything else by its length. */
export const quotaWindow = (l: QuotaLimit) => (l.hours === 168 ? t("quotaWeek") : l.hours > 48 ? `${Math.round(l.hours / 24)} d` : `${Math.round(l.hours)} h`);
/** What is spent, as each tool's own page tells it. Rounded up: 0 % is really nothing. */
export const quotaUsed = (l: QuotaLimit) => (l.left === null ? t("quotaRenewed") : `${Math.ceil((1 - l.left) * 100 - 1e-6)}%`);
const untilReset = (l: QuotaLimit) => Math.max(0, (l.resetsAt! - Date.now()) / 1000);
export const quotaReset = (l: QuotaLimit) => (l.resetsAt ? t("quotaResets").replace("{d}", duration(untilReset(l))) : "");
/** Why the numbers cannot be trusted, and from when they are. */
export const quotaError = (q: Quota) => (q.error ? `${t("quotaNoAnswer")}${q.at && q.limits.some((l) => l.left !== null) ? ` · ${t("dataFrom")} ${ago(q.at)}` : ""}` : "");

/** "Codex · week: 92% used", one for each limit running out. */
export const lowQuotaTexts = (st: HoloState): { title: string; note: string }[] =>
  lowQuotas(st.quotas).map(({ quota, limit }) => ({ title: `${quotaName(quota, limit)} · ${quotaWindow(limit)}: ${t("quotaUsed").replace("{n}", quotaUsed(limit))}`, note: quotaReset(limit) }));

/** "88%", what is left as the map tells it: with what is used it adds up to 100. */
export const leftText = (left: number) => `${Math.floor(left * 100 + 1e-6)}%`;

/** The figure under a tank: "88%"; "45·90" for two groups of models; the lowest when there are more. */
export function tankText(levels: number[]): string {
  const texts = [...new Set(levels.map(leftText))];
  if (texts.length === 2) return texts.map((x) => x.slice(0, -1)).join("·");
  return levels.length ? leftText(Math.min(...levels)) : "?";
}

/** The headline: which tool to give the next job to, and why. Null when there is nothing to choose. */
export function nextJobText(st: HoloState): { title: string; note: string } | null {
  const best = nextJob(st.quotas, Date.now());
  if (!best) return null;
  const { quota, limit } = best;
  return {
    title: t("nextJob").replace("{q}", quotaName(quota, limit)),
    note: [t("quotaLeft").replace("{n}", leftText(limit.left ?? 1)).replace("{w}", quotaWindow(limit)), quotaReset(limit)].filter(Boolean).join(", "),
  };
}

/** "Claude: 60% left", one for each level of the tanks on the map. */
export const fuelTexts = (st: HoloState): { text: string; bad: boolean }[] =>
  st.quotas.flatMap((q) =>
    q.error
      ? [{ text: `${quotaName(q)}: ${quotaError(q)}`, bad: true }]
      : fuelOf(q).map((f) => ({ text: `${quotaName(q, f)}: ${t("fuelLeft").replace("{n}", leftText(f.left))}`, bad: quotaLevel(f.left) === "crit" })),
  );

/** "on an even pace, 40% used", to compare with what is. */
export function quotaPaceText(l: QuotaLimit): string {
  const pace = quotaPace(l, Date.now());
  return pace === null ? "" : t("quotaPace").replace("{n}", `${Math.round((1 - pace) * 100)}%`);
}

/** The mark on the bar is where an even pace would have it: past the mark, it is going too fast. */
const bar = (l: QuotaLimit) => {
  const pace = quotaPace(l, Date.now());
  const title = [l.left === null ? quotaUsed(l) : "", quotaPaceText(l), quotaReset(l)].filter(Boolean).join(" · ");
  return `<div class="bar" title="${esc(title)}"><span>${esc(quotaWindow(l))}</span><i style="--v:${1 - (l.left ?? 1)}${pace === null ? "" : `;--p:${(1 - pace).toFixed(2)}`}" class="${quotaLevel(l.left)}${pace === null ? "" : " pace"}"></i><em>${l.left === null ? "↻" : quotaUsed(l)}</em></div>`;
};

/** A line for each tool, or for each group of models with limits of its own. */
export function quotasHtml(st: HoloState): string {
  if (!st.quotas.length) return "";
  const rows = st.quotas.flatMap((q) => {
    const scopes = [...new Set(q.limits.map((l) => l.scope))];
    const lines = scopes.map((scope) => {
      const list = q.limits.filter((l) => l.scope === scope).sort((a, b) => a.hours - b.hours);
      const resets = list.filter((l) => l.resetsAt).map((l) => `<span title="${esc(`${quotaWindow(l)}: ${quotaReset(l)}`)}">${esc(duration(untilReset(l)))}</span>`);
      return `<li><div class="quota-head"><b>${esc(quotaName(q, list[0]))}</b>${resets.length ? `<small>↻ ${resets.join(" · ")}</small>` : ""}</div><div class="quota-bars">${list.map(bar).join("")}</div></li>`;
    });
    if (q.error) lines.push(`<li class="quota-err" title="${esc(q.error)}">${lines.length ? "" : `<b>${esc(quotaName(q))}</b> `}<small class="warn-text">${esc(quotaError(q))}</small></li>`);
    return lines;
  });
  return `<h3 data-section="quotas">${esc(t("quotaTitle"))}</h3><ul class="quotas">${rows.join("")}</ul>`;
}
