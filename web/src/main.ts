import { trimEvents } from "../../shared/events.ts";
import type { HoloPatch, HoloState, HoloTick } from "../../shared/types.ts";
import { getLang, setHostRoles, setLang } from "./i18n.ts";
import { Nav, isPocket, onPocketChange } from "./nav.ts";
import { Panel } from "./panel.ts";
import { PocketView } from "./pocket.ts";
import { Scene } from "./scene.ts";
import { startTrends, onTrends } from "./trends.ts";
import { TextView } from "./textview.ts";
import { checkSession, signedIn } from "./auth.ts";
import "./style.css";

setLang(getLang());
// nothing is asked for or drawn without a session
await signedIn();

const canvas = document.querySelector<HTMLCanvasElement>("#map")!;
const hud = document.querySelector<HTMLElement>("#hud")!;

const scene = new Scene(canvas, {
  onPick: (pick) => panel.selectFromMap(pick),
  onHover: (pick, x, y) => panel.showTooltip(pick, x, y),
});

const nav = new Nav();
const panel = new Panel(hud, nav, {
  onSelect: (pick) => scene.focus(pick),
  onResetView: () => scene.resetView(),
  onZoom: (f) => scene.zoomBy(f),
  onLangChange: () => {
    scene.relayout();
    pocket.render();
  },
  onPage: () => syncView(),
  onTextMode: () => syncView(),
  onTextGo: (tab, section) => text.go(tab, section),
  onSettingsSaved: (settings) => {
    if (state) apply({ ...state, settings });
  },
});

const text = new TextView(hud);
const pocket = new PocketView(hud, panel, nav, () => syncView());

/**
 * Which view is on: the map with its panel, the same state as a page of text,
 * or, on phones, the pocket view. The map is only drawn while it can be seen.
 */
function syncView(): void {
  const small = isPocket();
  const asText = !small && panel.textMode;
  const wasPaused = scene.paused;
  document.body.classList.toggle("pocket-view", small);
  document.body.classList.toggle("pk-map", small && pocket.tab === "map");
  document.body.classList.toggle("textmode", asText);
  scene.paused = asText || (small && (pocket.tab !== "map" || nav.page !== null));
  text.show(asText);
  pocket.show(small);
  if (wasPaused && !scene.paused) {
    fitPanel();
    scene.relayout();
  }
}
onPocketChange(() => {
  panel.layoutChanged();
  syncView();
});

const fitPanel = () => scene.setInsetRight(panel.panelWidth);
new ResizeObserver(fitPanel).observe(document.body);
new MutationObserver(fitPanel).observe(document.body, { attributes: true, attributeFilter: ["class"] });
// the header wraps differently once fonts load or the language changes
const hudTop = document.querySelector<HTMLElement>(".hud-top")!;
new ResizeObserver(() => {
  document.body.style.setProperty("--hud-h", `${hudTop.offsetHeight}px`);
  if (!scene.paused) scene.relayout();
}).observe(hudTop);

// --- live link ----------------------------------------------------------------
// The server sends the whole state once, then only what changed ("patch"),
// plus a "tick" every 15 s. No message for STALE_MS = the link is dead: the
// map is dimmed and the stream is opened again (EventSource gives up for good
// after an error status such as a 502 while the server restarts).

const STALE_MS = 40_000;
let state: HoloState | null = null;
let lastMessageAt = 0;
let es: EventSource | null = null;
let retryMs = 1000;
let retryTimer: number | undefined;

function apply(next: HoloState): void {
  state = next;
  setHostRoles(next.settings.hosts);
  scene.setState(next);
  panel.setState(next);
  text.setState(next);
  pocket.setState(next);
}

function patch(p: HoloPatch): void {
  if (!state) return;
  const next: HoloState = { ...state, generatedAt: p.generatedAt };
  if (p.sources) next.sources = p.sources;
  if (p.hosts) {
    const known = new Set(state.hosts.map((h) => h.id));
    next.hosts = state.hosts.map((h) => {
      const changed = p.hosts!.find((x) => x.id === h.id);
      return changed ? { ...h, ...changed, containers: changed.containers ?? h.containers } : h;
    });
    for (const h of p.hosts) if (!known.has(h.id)) next.hosts.push({ ...h, containers: h.containers ?? [] });
  }
  if (p.sessions) next.sessions = p.sessions;
  if (p.routes) next.routes = p.routes;
  if (p.strayAlerts) next.strayAlerts = p.strayAlerts;
  if (p.lan) next.lan = p.lan;
  if (p.settings) next.settings = p.settings;
  if (p.health) next.health = p.health;
  if (p.snoozed) next.snoozed = p.snoozed;
  if (p.pulls) next.pulls = p.pulls;
  if (p.worktrees) next.worktrees = p.worktrees;
  if (p.events) next.events = p.events;
  else if (p.newEvents) next.events = trimEvents([...p.newEvents, ...state.events]);
  apply(next);
}

function heard(): void {
  lastMessageAt = Date.now();
  retryMs = 1000;
  updateLink();
}

const loadedAt = Date.now();

function updateLink(): void {
  // never heard from the server: say so after a few seconds instead of an empty map
  const stale = state ? Date.now() - lastMessageAt > STALE_MS : Date.now() - loadedAt > 5000;
  scene.setStale(stale && state !== null);
  panel.setLink({ stale, lastMessageAt: lastMessageAt || null });
}

function connect(): void {
  window.clearTimeout(retryTimer);
  es?.close();
  const source = new EventSource("api/stream");
  es = source;
  source.onmessage = (e) => {
    heard();
    apply(JSON.parse(e.data));
  };
  source.addEventListener("patch", (e) => {
    heard();
    patch(JSON.parse((e as MessageEvent).data));
  });
  source.addEventListener("tick", (e) => {
    heard();
    const tick = JSON.parse((e as MessageEvent).data) as HoloTick;
    if (state) {
      state = { ...state, generatedAt: tick.generatedAt, sources: tick.sources };
      panel.setState(state);
      text.setState(state);
      pocket.setState(state);
    }
  });
  source.onerror = () => {
    if (source.readyState !== EventSource.CLOSED) return;
    scheduleReconnect();
    void checkSession();
  };
}

function scheduleReconnect(): void {
  window.clearTimeout(retryTimer);
  retryTimer = window.setTimeout(connect, retryMs);
  retryMs = Math.min(30_000, retryMs * 2);
}

// Watchdog: a stream that went quiet (sleeping laptop, dropped proxy) is reopened.
setInterval(() => {
  updateLink();
  if (lastMessageAt && Date.now() - lastMessageAt > STALE_MS && es?.readyState !== EventSource.CONNECTING) connect();
}, 5000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && Date.now() - lastMessageAt > STALE_MS) connect();
});

onTrends(() => {
  panel.render();
  text.render();
  pocket.render();
});
startTrends();
connect();
fitPanel();
syncView();
