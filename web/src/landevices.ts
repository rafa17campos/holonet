// Helpers about home LAN devices shared by the map, the panel and the text view.

import type { LanDevice, LanKind } from "../../shared/types.ts";
import { tWhat } from "./i18n.ts";

/** Devices that appeared after the first scan, in the last `withinMs`. */
export function newLanDevices(lan: LanDevice[], withinMs = 86400_000): LanDevice[] {
  if (!lan.length) return [];
  // everything found by the very first scan shares its firstSeen: that is the baseline, not news
  const baseline = Math.min(...lan.map((d) => d.firstSeen));
  // (the server logs lan_new for exactly these: any MAC after the first scan)
  // a device you already named or described is not news
  return lan.filter((d) => !d.labelled && d.firstSeen > baseline && Date.now() - d.firstSeen < withinMs);
}

/** The name a LAN device goes by, if it has one. */
export const lanRealName = (d: LanDevice) => d.host ?? d.names[0] ?? null;
/** The name to show for a LAN device: its own, or what it is. */
export const lanName = (d: LanDevice) => lanRealName(d) ?? tWhat(d.what, d.brand);

/** Page titles that say nothing about the device. */
const GENERIC_TITLE = /^(error|unauthorized|forbidden|moved|found|redirect(ing)?|document moved|object moved|login|index of \/|\d{3}\b.*|not found|bad request|welcome|untitled)$/i;
/** What a device serves on the web, by page title. */
export const lanTitles = (d: LanDevice) => [...new Set(d.ports.map((p) => p.web?.title).filter((x): x is string => !!x && !GENERIC_TITLE.test(x)))];

export const LAN_KIND_ORDER: readonly LanKind[] = ["router", "network", "server", "nas", "vm", "pc", "phone", "tv", "speaker", "printer", "camera", "iot", "unknown"];

/** Online first, by kind, then by address. */
export function sortForMap(lan: LanDevice[]): LanDevice[] {
  const ip = (d: LanDevice) => Number(d.ip.split(".")[3] ?? 0);
  return [...lan].sort((a, b) => Number(b.online) - Number(a.online) || LAN_KIND_ORDER.indexOf(a.kind) - LAN_KIND_ORDER.indexOf(b.kind) || ip(a) - ip(b));
}
