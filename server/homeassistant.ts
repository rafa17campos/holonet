// What Home Assistant knows about the devices of the LAN, by MAC address.
//
// Read-only: it opens a WebSocket, lists the device and area registries and
// closes it. Those commands need no administrator, so give holonet the token
// of a plain Home Assistant user, not yours.

import { readFileSync } from "node:fs";
import type { LanHa } from "../shared/types.ts";
import { CONFIG } from "./config.ts";
import { settings } from "./settings.ts";

interface HaDevice {
  name: string | null;
  name_by_user: string | null;
  manufacturer: string | null;
  model: string | null;
  area_id: string | null;
  connections: [string, string][];
}

interface HaArea {
  area_id: string;
  name: string;
}

const text = (s: unknown) => (typeof s === "string" && s.trim() ? s.trim().slice(0, 80) : null);

/** Registry devices with a network MAC (Zigbee and Bluetooth addresses are not on the LAN). */
export function haByMac(devices: HaDevice[], areas: HaArea[]): Map<string, LanHa> {
  const area = new Map(areas.map((a) => [a.area_id, a.name]));
  const out = new Map<string, LanHa>();
  for (const d of devices) {
    const name = text(d.name_by_user) ?? text(d.name);
    if (!name) continue;
    for (const [type, value] of d.connections ?? []) {
      if (type !== "mac") continue;
      out.set(String(value).toLowerCase(), {
        name,
        maker: text(d.manufacturer),
        model: text(d.model),
        area: d.area_id ? text(area.get(d.area_id)) : null,
      });
    }
  }
  return out;
}

function haToken(): string {
  try {
    return CONFIG.haTokenFile ? readFileSync(CONFIG.haTokenFile, "utf8").trim() : "";
  } catch {
    return "";
  }
}

/** Runs the list commands over one authenticated connection. */
function ask(url: string, token: string, commands: string[], timeoutMs: number): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${url.replace(/^http/, "ws")}/api/websocket`);
    const results = new Map<number, unknown>();
    const finish = (err: Error | null) => {
      clearTimeout(timer);
      ws.close();
      if (err) reject(err);
      else resolve(commands.map((_, i) => results.get(i + 1)));
    };
    const timer = setTimeout(() => finish(new Error("Home Assistant: timeout")), timeoutMs);
    ws.addEventListener("error", () => finish(new Error("Home Assistant: cannot connect")));
    ws.addEventListener("close", () => finish(new Error("Home Assistant: connection closed")));
    ws.addEventListener("message", (e) => {
      let m: { type?: string; id?: number; success?: boolean; result?: unknown };
      try {
        m = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (m.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: token }));
      else if (m.type === "auth_invalid") finish(new Error("Home Assistant: token rejected"));
      else if (m.type === "auth_ok") commands.forEach((type, i) => ws.send(JSON.stringify({ id: i + 1, type })));
      else if (m.type === "result" && m.id) {
        if (!m.success) return finish(new Error(`Home Assistant: ${commands[m.id - 1]} refused`));
        results.set(m.id, m.result);
        if (results.size === commands.length) finish(null);
      }
    });
  });
}

/** Home Assistant's devices by MAC; null when it is not configured (no URL or no token). */
export async function collectHa(): Promise<Map<string, LanHa> | null> {
  const url = settings().homeAssistantUrl;
  const token = haToken();
  if (!url || !token) return null;
  const [devices, areas] = await ask(url, token, ["config/device_registry/list", "config/area_registry/list"], 10_000);
  return haByMac(devices as HaDevice[], areas as HaArea[]);
}
