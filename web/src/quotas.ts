// What is spent of the plans of Claude, Codex and Antigravity: the words and the
// bars the panel, the phone and the text mode share.

import { FUEL_PLACES, TANK_HOURS, fuelOf, lowQuotas, nextJob, quotaLevel, quotaPace, refilled, type Fuel, type FuelPlace } from "../../shared/quotas.ts";
import type { HoloState, Quota, QuotaLimit, QuotaTool } from "../../shared/types.ts";
import { esc } from "./editor.ts";
import { ago, duration, t } from "./i18n.ts";

const NAME: Record<QuotaTool, string> = { claude: "Claude", codex: "Codex", agy: "Antigravity" };
export const quotaName = (q: Quota, l?: { scope: string | null }) => `${NAME[q.tool]}${l?.scope ? ` · ${l.scope}` : ""}`;
/** "5 h", "week"; anything else by its length. */
export const quotaWindow = (l: { hours: number }) => (l.hours === 168 ? t("quotaWeek") : l.hours > TANK_HOURS ? `${Math.round(l.hours / 24)} d` : `${Math.round(l.hours)} h`);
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

/** The figure under a tank or a rack: "88%"; "45·90" for two groups of models; the lowest when there are more. */
export function tankText(levels: number[]): string {
  const texts = [...new Set(levels.map(leftText))];
  if (texts.length === 2) return texts.map((x) => x.slice(0, -1)).join("·");
  return levels.length ? leftText(Math.min(...levels)) : "–";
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

/** "Claude: 60% (5 h), 80% (week) left", a line for each group of models in the tanks and the store. */
export const fuelTexts = (st: HoloState): { text: string; bad: boolean }[] =>
  st.quotas.flatMap((q) => {
    if (q.error) return [{ text: `${quotaName(q)}: ${quotaError(q)}`, bad: true }];
    const levels = FUEL_PLACES.flatMap((place) => fuelOf(q, place));
    return [...new Set(levels.map((l) => l.scope))].map((scope) => {
      const mine = levels.filter((l) => l.scope === scope);
      return { text: `${quotaName(q, { scope })}: ${t("fuelLeft").replace("{n}", mine.map((l) => `${leftText(l.left)} (${quotaWindow(l)})`).join(", "))}`, bad: mine.some((l) => quotaLevel(l.left) === "crit") };
    });
  });

/** "TANKS · 5 h": with the window only when it is the same for every tool. */
export function fuelTitle(list: Quota[], place: FuelPlace): string {
  const windows = [...new Set(list.flatMap((q) => fuelOf(q, place)).map(quotaWindow))];
  return [t(place === "tanks" ? "fuelTanks" : "fuelStore"), ...(windows.length === 1 ? windows : [])].join(" · ");
}

/** A tank or rack to fill, and what it held. */
export interface Refill {
  tool: QuotaTool;
  place: FuelPlace;
  from: Fuel[];
}
export const fuelKey = (tool: QuotaTool, place: FuelPlace) => `${place}:${tool}`;

/**
 * What was filled since the levels in `known`, which are brought up to date. A
 * tool that does not answer keeps its own. The tanks first, as on the map from
 * left to right: no tanker has to go past one that is unloading.
 */
export function refills(known: Map<string, Fuel[]>, list: Quota[]): Refill[] {
  return FUEL_PLACES.flatMap((place) =>
    list.filter((q) => !q.error).flatMap((q) => {
      const now = fuelOf(q, place);
      const from = known.get(fuelKey(q.tool, place)) ?? [];
      if (now.length) known.set(fuelKey(q.tool, place), now);
      return refilled(from, now) ? [{ tool: q.tool, place, from }] : [];
    }),
  );
}

/** Closer than this to an even pace, in points, is going at it. */
const ON_PACE = 3;

/** What the mark on the bar means for what is spent: "12 points over an even pace". */
export function quotaPaceText(l: QuotaLimit, now = Date.now()): string {
  const pace = quotaPace(l, now);
  if (pace === null || l.left === null) return "";
  const over = Math.round((pace - l.left) * 100);
  return t(Math.abs(over) < ON_PACE ? "quotaOnPace" : over > 0 ? "quotaOverPace" : "quotaUnderPace").replace("{n}", String(Math.abs(over)));
}

/** The mark on the bar is where an even pace would have it: past the mark, it is going too fast. */
const bar = (l: QuotaLimit) => {
  const pace = quotaPace(l, Date.now());
  const title = [l.left === null ? quotaUsed(l) : "", quotaPaceText(l), quotaReset(l)].filter(Boolean).join(" · ");
  return `<div class="bar" title="${esc(title)}"><span>${esc(quotaWindow(l))}</span><i style="--v:${1 - (l.left ?? 1)}${pace === null ? "" : `;--p:${(1 - pace).toFixed(2)}`}" class="${quotaLevel(l.left)}${pace === null ? "" : " pace"}"></i><em>${l.left === null ? "↻" : quotaUsed(l)}</em></div>`;
};

/** The tooltips of the bars, for who has nothing to point with. */
const paces = (list: QuotaLimit[]) => {
  const said = list.map((l) => [quotaWindow(l), quotaPaceText(l)]).filter(([, pace]) => pace);
  return said.length ? `<small class="phone-only">${esc(said.map((x) => x.join(": ")).join(" · "))}</small>` : "";
};

/** A line for each tool, or for each group of models with limits of its own. */
export function quotasHtml(st: HoloState): string {
  if (!st.quotas.length) return "";
  const rows = st.quotas.flatMap((q) => {
    const scopes = [...new Set(q.limits.map((l) => l.scope))];
    const lines = scopes.map((scope) => {
      const list = q.limits.filter((l) => l.scope === scope).sort((a, b) => a.hours - b.hours);
      const resets = list.filter((l) => l.resetsAt).map((l) => `<span title="${esc(`${quotaWindow(l)}: ${quotaReset(l)}`)}">${esc(duration(untilReset(l)))}</span>`);
      return `<li><div class="quota-head"><b>${esc(quotaName(q, list[0]))}</b>${resets.length ? `<small>↻ ${resets.join(" · ")}</small>` : ""}</div><div class="quota-bars">${list.map(bar).join("")}</div>${paces(list)}</li>`;
    });
    if (q.error) lines.push(`<li class="quota-err" title="${esc(q.error)}">${lines.length ? "" : `<b>${esc(quotaName(q))}</b> `}<small class="warn-text">${esc(quotaError(q))}</small><small class="phone-only">${esc(q.error)}</small></li>`);
    return lines;
  });
  return `<h3 data-section="quotas">${esc(t("quotaTitle"))}</h3><ul class="quotas">${rows.join("")}</ul>`;
}
