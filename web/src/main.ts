import { applyPatch } from "../../shared/patch.ts";
import type { HoloPatch, HoloState, HoloTick } from "../../shared/types.ts";
import { getLang, setHostRoles, setLang } from "./i18n.ts";
import { Console } from "./console.ts";
import { Nav, isPocket, onPocketChange } from "./nav.ts";
import { Panel } from "./panel.ts";
import { PocketView } from "./pocket.ts";
import { Scene } from "./scene.ts";
import { startTrends, onTrends } from "./trends.ts";
import { checkSession, signedIn } from "./auth.ts";
import { newVersion } from "./version.ts";
import "./style.css";
import "./console.css";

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
    term.render();
  },
  onPage: () => syncView(),
  onTextMode: () => syncView(),
  onTextGo: (tab, to) => term.fromChip(tab, to),
  onTextPick: (pick) => (pick ? term.reveal(pick) : term.prompt("command")),
  onTextCard: () => term.cardChanged(),
  onSettingsSaved: (settings) => {
    if (state) apply({ ...state, settings });
  },
});

const click = (sel: string) => document.querySelector<HTMLElement>(sel)?.click();
const term = new Console(hud, {
  openCard: (pick) => panel.openCard(pick),
  openPlain: (key, html) => panel.openPlain(key, html),
  closeCard: () => panel.closeCard(),
  get cardKey() {
    return panel.cardKey;
  },
  open: (what) => {
    if (what === "map") click(".hud-top .view");
    else if (what === "lang") click(".hud-top .lang");
    else if (what === "settings") panel.openSettings(true);
    else if (what === "help") panel.openHelp();
    else if (what === "jobs") panel.openJobs(document.querySelector<HTMLElement>(".cx-list")!);
    else return panel.openDigest();
    return true;
  },
});
const pocket = new PocketView(hud, panel, nav, () => syncView());

/**
 * Which view is on: the map with its panel, the console,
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
  term.show(asText);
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
  term.setState(next);
  pocket.setState(next);
}

function patch(p: HoloPatch): void {
  if (!state) return;
  apply(applyPatch(state, p));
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
    void newVersion().then((is) => is !== null && panel.setNewVersion(is));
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
      term.setState(state);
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
  term.render();
  pocket.render();
});
startTrends();
connect();
fitPanel();
syncView();
