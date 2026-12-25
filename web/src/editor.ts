// Editing the settings from the interface. An edit works on a draft copy;
// every field carries the path of what it changes (data-path, parts joined by
// "|" because container names can have dots). Saving sends the whole draft
// with the revision it started from: if somebody saved in between, the server
// says so and nothing is overwritten.

import { prove, writeFetch } from "./auth.ts";
import type { Container, Faction, HostSettings, LanDevice, Place, Settings } from "../../shared/types.ts";
import { PLACES } from "../../shared/types.ts";
import { LAN_WHATS, t, tFaction, tWhat } from "./i18n.ts";

export const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const FACTIONS: Faction[] = ["protocol", "astromech", "probe", "trooper", "hunter", "bb8", "jawa"];
const PLACE_LABEL: Record<Place, Parameters<typeof t>[0]> = {
  base: "placeBase", bridge: "placeBridge", computer: "placeComputer", hangar: "placeHangar",
  copilot: "placeCopilot", pod: "placePod", planet1: "placePlanet1", planet2: "placePlanet2",
};

export type SaveOutcome = { ok: true; settings: Settings } | { ok: false; conflict: boolean; error: string; settings?: Settings };

/** `proof`: a passkey's yes, which the server asks for when a stored token would go to another address. */
export async function putSettings(draft: Settings, proof?: unknown): Promise<SaveOutcome> {
  try {
    const res = await writeFetch("api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Holonet-Write": "1" },
      body: JSON.stringify({ ...draft, proof }),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: string; settings?: Settings; confirm?: boolean };
    if (res.ok && body.settings) return { ok: true, settings: body.settings };
    if (body.confirm && !proof) {
      const { grafanaUrl, vulnwatchUrl, homeAssistantUrl } = draft;
      const proven = await prove({ for: "sources", sources: { grafanaUrl, vulnwatchUrl, homeAssistantUrl } });
      if (typeof proven === "string") return { ok: false, conflict: false, error: t(proven === "noPasskey" ? "sourcesNoPasskey" : "accNotConfirmed") };
      return putSettings(draft, proven.proof);
    }
    return { ok: false, conflict: res.status === 409, error: body.error ?? `HTTP ${res.status}`, settings: body.settings };
  } catch (err) {
    return { ok: false, conflict: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Fields that mean "nothing" when left empty. */
const NULLABLE = /\|(name|what|host|note|place|lanIp|nodeJob|winJob|ohmJob|wudWatcher|diskMount|memNormal)$/;

/** Sets the value at `path` in the draft, creating what is missing on the way. */
export function setPath(draft: Settings, path: string, raw: string): void {
  const parts = path.split("|");
  let node: Record<string, unknown> = draft as unknown as Record<string, unknown>;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (node[key] === undefined || node[key] === null) {
      // a LAN label that does not exist yet
      node[key] = parts[0] === "lanLabels" && i === 1 ? { name: null, what: null, host: null, note: null } : {};
    }
    node = node[key] as Record<string, unknown>;
  }
  const last = parts[parts.length - 1];
  if (path === "allowedHosts") {
    (draft as Settings).allowedHosts = raw.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
    return;
  }
  if (parts[0] === "factions") {
    if (raw) node[last] = raw;
    else delete node[last];
    return;
  }
  node[last] = raw === "" && NULLABLE.test(path) ? null : raw;
}

// --- field builders --------------------------------------------------------------------

const field = (label: string, input: string, hint = "") => `<label class="f"><span>${esc(label)}</span>${input}${hint ? `<small>${esc(hint)}</small>` : ""}</label>`;
const text = (path: string, value: string | null | undefined, placeholder = "", type = "text") =>
  `<input type="${type}" data-path="${esc(path)}" value="${esc(value ?? "")}" placeholder="${esc(placeholder)}" spellcheck="false" autocomplete="off">`;
function select(path: string, value: string | null | undefined, options: [string, string][]): string {
  return `<select data-path="${esc(path)}">${options.map(([v, label]) => `<option value="${esc(v)}"${v === (value ?? "") ? " selected" : ""}>${esc(label)}</option>`).join("")}</select>`;
}
const hostOptions = (s: Settings, empty: string): [string, string][] => [["", empty], ...s.hosts.map((h): [string, string] => [h.id, h.id])];
const buttons = (extra = "") => `<div class="f-actions"><button class="btn primary" data-save>${esc(t("save"))}</button><button class="btn" data-cancel>${esc(t("cancel"))}</button>${extra}<span class="f-status" role="status"></span></div>`;

/** "This is called…, this is…": what you say about a LAN device. */
export function lanForm(draft: Settings, d: LanDevice): string {
  const l = draft.lanLabels[d.mac];
  const base = `lanLabels|${d.mac}`;
  const whats: [string, string][] = [["", t("autoOpt")], ...LAN_WHATS.map((w): [string, string] => [w, tWhat(w, null)])];
  return `<div class="form" data-form>
    ${field(t("fName"), text(`${base}|name`, l?.name, d.names[0] ?? ""))}
    ${field(t("fWhat"), select(`${base}|what`, l?.what, whats))}
    ${field(t("fHost"), select(`${base}|host`, l?.host, hostOptions(draft, t("autoOpt"))))}
    ${field(t("fNote"), `<textarea data-path="${esc(`${base}|note`)}" rows="2">${esc(l?.note ?? "")}</textarea>`)}
    ${buttons(l ? `<button class="btn" data-forget="${esc(d.mac)}">${esc(t("removeLabel"))}</button>` : "")}
  </div>`;
}

/** The type (faction) of a container. */
export function containerForm(draft: Settings, c: Container): string {
  const options: [string, string][] = [["", t("autoOpt")], ...FACTIONS.map((f): [string, string] => [f, tFaction(f)])];
  return `<div class="form" data-form>
    ${field(t("fFaction"), select(`factions|${c.name}`, draft.factions[c.name], options))}
    ${buttons()}
  </div>`;
}

function placeOptions(draft: Settings, id: string): [string, string][] {
  return [["", t("placeNone")], ...PLACES.map((p): [string, string] => {
    const holder = draft.hosts.find((h) => h.place === p && h.id !== id);
    return [p, `${t(PLACE_LABEL[p])}${holder ? ` · ${t("placeTaken")}: ${holder.id}` : ""}`];
  })];
}

/** Everything about one machine. */
export function hostFields(draft: Settings, h: HostSettings): string {
  const i = draft.hosts.indexOf(h);
  const p = (k: string) => `hosts|${i}|${k}`;
  return `${field(t("fRoleEs"), text(p("role|es"), h.role.es))}
    ${field(t("fRoleEn"), text(p("role|en"), h.role.en))}
    ${field(t("fPlace"), select(p("place"), h.place, placeOptions(draft, h.id)))}
    ${field(t("fLanIp"), text(p("lanIp"), h.lanIp, "192.168.1.10"))}
    <details class="f-more"><summary>Prometheus · WUD</summary>
      ${field(t("fNodeJob"), text(p("nodeJob"), h.nodeJob))}
      ${field(t("fWinJob"), text(p("winJob"), h.winJob))}
      ${field(t("fOhmJob"), text(p("ohmJob"), h.ohmJob))}
      ${field(t("fWud"), text(p("wudWatcher"), h.wudWatcher))}
      ${field(t("fDisk"), text(p("diskMount"), h.diskMount, "/"))}
      ${field(t("fMemNormal"), text(p("memNormal"), h.memNormal === null ? "" : String(h.memNormal), "75"))}
    </details>`;
}

export function hostForm(draft: Settings, id: string): string {
  const h = draft.hosts.find((x) => x.id === id);
  if (!h) return "";
  return `<div class="form" data-form>${hostFields(draft, h)}${buttons(`<button class="btn danger" data-delete-host="${esc(id)}">${esc(t("deleteHost"))}</button>`)}</div>`;
}

/** Removes a machine and everything that points at it. */
export function deleteHost(draft: Settings, id: string): void {
  draft.hosts = draft.hosts.filter((h) => h.id !== id);
  draft.routes = draft.routes.filter((r) => r.host !== id);
  draft.extraUnits = draft.extraUnits.filter((u) => u.host !== id);
  for (const l of Object.values(draft.lanLabels)) if (l.host === id) l.host = null;
  if (draft.localHost === id) draft.localHost = "";
}

export function newHost(id: string): HostSettings {
  return { id, role: { es: "", en: "" }, place: null, lanIp: null, nodeJob: null, winJob: null, ohmJob: null, wudWatcher: null, diskMount: null, memNormal: null };
}

/** The whole settings window. */
export function settingsHtml(draft: Settings): string {
  const hosts = draft.hosts;
  const routeHosts: [string, string][] = [["edge", t("edgeHost")], ...hosts.map((h): [string, string] => [h.id, h.id])];
  const factionOptions: [string, string][] = FACTIONS.map((f) => [f, tFaction(f)]);
  return `<div class="form settings" data-form>
    <p class="hint">${esc(t("settingsHint"))}</p>
    <h3>${esc(t("sSources"))}</h3>
    <p class="hint">${esc(t("sourcesHint"))}</p>
    ${field(t("fPrometheus"), text("prometheusUrl", draft.prometheusUrl, "http://prometheus:9090", "url"))}
    ${field(t("fGrafana"), text("grafanaUrl", draft.grafanaUrl, "http://grafana:3000", "url"))}
    ${field(t("fVulnwatch"), text("vulnwatchUrl", draft.vulnwatchUrl ?? "", "http://vulnwatch:8099", "url"))}
    ${field(t("fHomeAssistant"), text("homeAssistantUrl", draft.homeAssistantUrl ?? "", "http://homeassistant:8123", "url"))}
    ${field(t("fLocalHost"), select("localHost", draft.localHost, hostOptions(draft, t("noneOpt"))))}
    ${field(t("fLanCidr"), text("lanCidr", draft.lanCidr, "192.168.1.0/24"))}

    <h3>${esc(t("sHosts"))} · ${hosts.length}</h3>
    ${hosts.map((h) => `<details class="f-host"><summary><b>${esc(h.id)}</b> <small>${esc(h.role.es || h.role.en)}</small></summary>
      ${hostFields(draft, h)}
      <button class="btn danger" data-delete-host="${esc(h.id)}">${esc(t("deleteHost"))}</button></details>`).join("")}
    <div class="f-row"><input data-new-host placeholder="${esc(t("newHostId"))}" spellcheck="false" autocomplete="off"><button class="btn" data-add-host>${esc(t("addHost"))}</button></div>

    <h3>${esc(t("sRoutes"))} · ${draft.routes.length}</h3>
    ${draft.routes.map((r, i) => `<div class="f-row">${text(`routes|${i}|url`, r.url, "https://", "url")}${select(`routes|${i}|host`, r.host, routeHosts)}<button class="btn" data-remove="routes|${i}" aria-label="${esc(t("remove"))}">✕</button></div>`).join("")}
    <button class="btn" data-add="routes">${esc(t("addRoute"))}</button>

    <h3>${esc(t("sUnits"))} · ${draft.extraUnits.length}</h3>
    ${draft.extraUnits.map((u, i) => `<div class="f-unit">
      <div class="f-row">${select(`extraUnits|${i}|host`, u.host, hosts.map((h): [string, string] => [h.id, h.id]))}${text(`extraUnits|${i}|name`, u.name, "name")}${select(`extraUnits|${i}|faction`, u.faction, factionOptions)}<button class="btn" data-remove="extraUnits|${i}" aria-label="${esc(t("remove"))}">✕</button></div>
      <div class="f-row">${text(`extraUnits|${i}|label`, u.label, t("fLabel"))}${text(`extraUnits|${i}|healthUrl`, u.healthUrl, t("fHealthUrl"), "url")}</div></div>`).join("")}
    ${hosts.length ? `<button class="btn" data-add="extraUnits">${esc(t("addUnit"))}</button>` : ""}

    <h3>${esc(t("sFactions"))} · ${Object.keys(draft.factions).length}</h3>
    ${Object.entries(draft.factions).sort().map(([name, f]) => `<div class="f-row"><code>${esc(name)}</code>${select(`factions|${name}`, f, [["", t("autoOpt")], ...factionOptions])}</div>`).join("")}

    <h3>${esc(t("sAllowed"))}</h3>
    ${field("", `<textarea data-path="allowedHosts" rows="3" spellcheck="false">${esc(draft.allowedHosts.join("\n"))}</textarea>`, t("allowedHint"))}
    ${buttons()}
  </div>`;
}

/** Adds an empty row to a list of the draft. */
export function addRow(draft: Settings, list: string): void {
  if (list === "routes") draft.routes.push({ url: "", host: "edge" });
  if (list === "extraUnits" && draft.hosts.length) draft.extraUnits.push({ host: draft.hosts[0].id, name: "", faction: "protocol", label: "", healthUrl: "" });
}

export function removeRow(draft: Settings, path: string): void {
  const [list, index] = path.split("|");
  if (list === "routes") draft.routes.splice(Number(index), 1);
  if (list === "extraUnits") draft.extraUnits.splice(Number(index), 1);
}

/** A machine taking a place that is taken: the other one is left without. */
export function settlePlaces(draft: Settings, changedIndex: number): void {
  const h = draft.hosts[changedIndex];
  if (!h?.place) return;
  for (const other of draft.hosts) if (other !== h && other.place === h.place) other.place = null;
}
