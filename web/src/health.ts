// Words for the slow things: backups, disks, keys, certificates, reboots.

import type { HealthItem, HoloState, HostState, HostTrend } from "../../shared/types.ts";
import { ago, t } from "./i18n.ts";
import { trendOf } from "./trends.ts";

/** A disk that fills up sooner than this is worth saying out loud. */
export const DISK_SOON_DAYS = 30;

const KIND = { backup: "hBackup", backup_check: "hCheck", offsite: "hOffsite", disk: "hDisk", key: "hKey", cert: "hCert", reboot: "hReboot" } as const;
export const healthKind = (i: HealthItem) => t(KIND[i.kind]);

/** What it said when it was last seen goes after saying that it is not seen. */
export const healthText = (i: HealthItem): string => (i.goneSince === undefined ? healthSaid(i) : `${t("hNoData")} · ${t("dataFrom")} ${ago(i.goneSince)} · ${healthSaid(i)}`);

function healthSaid(i: HealthItem): string {
  if (i.disk) {
    const d = i.disk;
    return [
      d.failing ? t("hSmartBad") : t("hSmartOk"),
      d.pending ? `${d.pending} ${t("hPending")}` : "",
      d.reallocated ? `${d.reallocated} ${t("hReallocated")}` : "",
      d.years !== null ? t("hYears").replace("{n}", String(d.years)) : "",
    ].filter(Boolean).join(" · ");
  }
  if (i.kind === "reboot") {
    if (i.level === "ok") return t("hRebootNone");
    return i.at === null ? t("hRebootPending") : t("hRebootSince").replace("{ago}", ago(i.at));
  }
  if (i.at === null) return t("unknown");
  if (i.kind === "key" || i.kind === "cert") {
    const days = Math.floor((i.at - Date.now()) / 86400_000);
    const expiry = days < 0 ? t("hExpired") : t("hExpires").replace("{d}", String(days));
    // under "*.example.com" the first label says which site it is
    const sites = i.subject.startsWith("*.") && !i.subject.includes(",") ? i.cert?.sites.map((s) => s.split(".")[0]) : i.cert && i.cert.sites.length > 1 ? i.cert.sites : [];
    return [expiry, sites?.join(", "), i.cert?.issuer].filter(Boolean).join(" · ");
  }
  return `${i.level === "bad" && i.kind !== "backup" ? `${t("hFailed")} · ` : ""}${t("hLast")} ${ago(i.at)}`;
}

/** "containers: no data for 2 h", when a machine's WUD went quiet. */
export function staleText(h: HostState): string | null {
  if (h.containersStale === null) return null;
  return h.containersStale ? `${t("noContainerData")} · ${t("dataFrom")} ${ago(h.containersStale)}` : t("noContainerData");
}

/** "tunnel: no data for 2 h", when a cloudflared that had connections went quiet. */
export const tunnelText = (h: HostState): string | null => (h.tunnelStale === null ? null : `${t("noTunnelData")} · ${t("dataFrom")} ${ago(h.tunnelStale)}`);

/** Why not to take what is said of its disk at its word: there is no data, or it is not from now. */
export const forecastNote = (tr: HostTrend): string => (tr.forecastAt === null ? t("diskNoData") : Date.now() - tr.forecastAt > 30 * 60_000 ? `${t("dataFrom")} ${ago(tr.forecastAt)}` : "");

/** Machines whose disk fills up within DISK_SOON_DAYS. */
export const fillingUp = (st: HoloState) =>
  st.hosts.flatMap((h) => {
    const f = trendOf(h.id)?.forecast;
    return f && f.days < DISK_SOON_DAYS ? [{ host: h.id, ...f }] : [];
  });
