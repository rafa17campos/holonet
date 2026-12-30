// What is wrong with a machine, in a few words and worst first.

import { fixUrgent, fixWaiting } from "../../shared/fix.ts";
import type { Container, HoloState, HostState } from "../../shared/types.ts";
import { fillingUp, healthKind, healthText, staleText, tunnelText } from "./health.ts";
import { count, fixShort, t } from "./i18n.ts";
import { gaugeLevel, memNormal } from "./levels.ts";
import { statusKey } from "./scene.ts";

export interface Issue {
  tone: "bad" | "warn" | "upd";
  text: string;
}

const pct = (v: number) => `${Math.round(v * 100)} %`;

export function containerIssues(c: Container): Issue[] {
  const out: Issue[] = [];
  if (c.status !== "running") out.push({ tone: "warn", text: t(statusKey(c.status)) });
  if (c.vulns?.fixableCritical) out.push({ tone: fixUrgent(c) ? "bad" : "warn", text: fixShort(c) });
  if (c.update) out.push({ tone: "upd", text: `▲ ${c.update.tag === "digest" ? t("digest") : c.update.tag}` });
  return out;
}

export function hostIssues(h: HostState, st: HoloState): Issue[] {
  if (h.up === false) return [{ tone: "bad", text: t("down") }];
  const out: Issue[] = [];
  const add = (tone: Issue["tone"], text: string) => out.push({ tone, text });
  const firing = (level: string) => h.alerts.filter((a) => a.state === "Alerting" && a.level === level);
  for (const a of firing("critical")) add("bad", a.name);
  if (h.tunnelConnections === 0) add("bad", `${t("tunnel")} ×0`);
  for (const [label, v, normal] of [[t("cpu"), h.cpu, null], [t("ram"), h.mem, memNormal(st, h.id)], [t("disk"), h.disk, null]] as const) {
    if (v !== null && gaugeLevel(v, normal) === "crit") add("bad", `${label} ${pct(v)}`);
  }
  const quiet = tunnelText(h);
  if (quiet) add("warn", quiet);
  const stale = staleText(h);
  if (stale) add("warn", stale);
  for (const c of h.containers) if (c.status !== "running") add("warn", `${c.name}: ${t(statusKey(c.status))}`);
  for (const a of firing("warning")) add("warn", a.name);
  for (const i of st.health) if (i.host === h.id && i.level !== "ok") add(i.level, `${healthKind(i)}: ${healthText(i)}`);
  for (const f of fillingUp(st)) if (f.host === h.id) add("warn", t("diskSoon").replace("{d}", String(f.days)));
  const cves = (list: Container[]) => list.reduce((n, c) => n + c.vulns!.fixableCritical, 0);
  const now = cves(h.containers.filter(fixUrgent));
  if (now) add("bad", count(now, "critFix", "critFixN"));
  const later = cves(h.containers.filter(fixWaiting));
  if (later) add("warn", `${count(later, "critFix", "critFixN")} · ${t("fixWaitShort")}`);
  const updates = h.containers.filter((c) => c.update).length;
  if (updates) add("upd", `▲ ${updates}`);
  return out;
}
