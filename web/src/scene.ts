// Canvas renderer for the galaxy map: the home base with its rooms, the distant
// planets, hyperspace lanes, the Outer Rim gate and every unit on them.

import { seats } from "./seats.ts";
import { fixAction, fixUrgent, fixWaiting } from "../../shared/fix.ts";
import type { Alert, Container, Faction, HoloState, HostState, LanDevice, Place, Quota, QuotaTool, Route, Session } from "../../shared/types.ts";
import { FUEL_PLACES, fuelOf, quotaLevel, type Fuel, type FuelPlace } from "../../shared/quotas.ts";
import { gaugeLevel, memNormal } from "./levels.ts";
import { fuelKey, fuelTitle, refills, tankText, type Refill } from "./quotas.ts";
import { NEBULA, nebulaArt, roomArt, windowArt, type RoomTheme } from "./rooms.ts";
import { forecastNote, staleText } from "./health.ts";
import { trendOf } from "./trends.ts";
import { CELL, FALCON, LAN_ICON, RACK, TABLE, TANK, eyeArt, falconArt, gateArt, lampArt, lanIconArt, podArt, podGlowArt, rackArt, rackHeight, tableArt, tankArt } from "./art.ts";
import { ago, fixShort, t, tFactionShort, tSessionState, tWhatShort } from "./i18n.ts";
import { lanRealName, newLanDevices, sortForMap } from "./landevices.ts";
import { drawPixels, drawSprite, planet, spriteSize, type SpriteName, type Variant } from "./sprites.ts";

export type Pick =
  | { type: "container"; container: Container }
  | { type: "session"; session: Session }
  | { type: "host"; id: string }
  | { type: "route"; route: Route }
  | { type: "alerts"; host: string | null; alerts: Alert[] }
  | { type: "gate" }
  | { type: "quotas" }
  | { type: "lan"; device: LanDevice };

interface Hit {
  x: number;
  y: number;
  w: number;
  h: number;
  pick: Pick;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const HOLO = "#7fe3ff";
const FACTION_ORDER: Faction[] = ["bb8", "protocol", "astromech", "probe", "trooper", "hunter", "jawa"];
const FACTION_SPRITE: Record<Faction, SpriteName> = {
  bb8: "bb8",
  protocol: "protocol",
  astromech: "astromech",
  probe: "probe",
  trooper: "trooper",
  hunter: "hunter",
  jawa: "jawa",
};
/** Second frame of each faction's idle animation. */
const IDLE_FRAME: Partial<Record<Faction, SpriteName>> = {
  protocol: "protocol2",
  astromech: "astromech2",
  probe: "probe2",
  jawa: "jawa2",
};
const SESSION_ORDER = { waiting: 0, busy: 1, idle: 2, offline: 3, ended: 4 } as const;
/** Idle this long, a pilot leaves the queue for the bench. */
const BENCH_AFTER_MS = 2 * 3600_000;
/** World pixels per second. */
const WALK_SPEED = 45;
/** A machine this busy (CPU) smokes. */
const SMOKE_AT = 0.9;
/** Seconds a supply ship takes from the gate to where something was deployed. */
const FLIGHT_S = 7;
/** Seconds a tanker takes from the gate to the depot or the store, and then to fill the tank or rack. */
const TANKER_S = 6;
const FILLING_S = 3;
/** Seconds between tankers: the one before has unloaded and gone. */
const TANKER_GAP_S = FILLING_S + 1;
/** The fuel and its light side, by how much is left. */
const FUEL_COLORS = { crit: ["#ef3b30", "#ff8a80"], warn: ["#ffb02e", "#ffe27a"], "": ["#3fcf6e", "#5cff8a"], unknown: ["#4a5468", "#6b7482"] };
/** How much a tank may grow for its cells to be whole pixels. */
const TANK_FIT = 0.1;
const FONT = 'ui-monospace, "JetBrains Mono", Menlo, monospace';

// Layouts, in world units: a wide one, and a tall one for phones where the
// areas are stacked so names stay readable while scrolling.
const LANDSCAPE = {
  world: { w: 1600, h: 1228 },
  home: { x: 20, y: 92, w: 1000, h: 930 },
  base: { x: 40, y: 120, w: 645, h: 880 },
  window: { x: 300, y: 152, w: 360, h: 68 },
  bridge: { x: 60, y: 232, w: 605, h: 748 },
  pilots: { x: 75, y: 264, w: 350, h: 376 },
  bridgeRoster: { x: 75, y: 652, w: 580, h: 320 },
  holotable: { x: 570, y: 372 },
  solo: { x: 480, y: 430 },
  screen: { x: 440, y: 512, w: 212, h: 112 },
  skywalker: { x: 112, y: 227 },
  computer: { x: 705, y: 120, w: 300, h: 530 },
  computerRoster: { x: 715, y: 284, w: 282, h: 360 },
  terminal: { x: 742, y: 150 },
  racks: { x: 902, y: 172 },
  hangar: { x: 705, y: 668, w: 300, h: 332 },
  falcon: { x: 872, y: 800 },
  chewie: { x: 740, y: 884 },
  grogu: { x: 95, y: 1130 },
  groguPilots: { x: 160, y: 1062, w: 392, h: 112 },
  falconRoster: { x: 715, y: 892, w: 282, h: 48 },
  hangarPilots: { x: 715, y: 944, w: 282, h: 50 },
  naboo: { x: 1330, y: 195, r: 80 },
  nabooRoster: { x: 1150, y: 300, w: 440, h: 270 },
  nabooPilots: { x: 1430, y: 105, w: 165, h: 180 },
  tatooine: { x: 1330, y: 690, r: 80 },
  tatooineRoster: { x: 1150, y: 795, w: 440, h: 220 },
  tatooinePilots: { x: 1430, y: 625, w: 165, h: 160 },
  gate: { x: 1084, y: 612, r: 24 },
  stray: { x: 1078, y: 480 },
  depot: { x: 556, y: 1052, w: 118, h: 164 },
  store: { x: 688, y: 1052, w: 118, h: 164 },
  lan: { x: 821, y: 1036, w: 769, h: 180 },
  lanRadar: { x: 878, y: 1133, r: 46 },
  lanRoster: { x: 938, y: 1064, w: 644, h: 146 },
};

type Layout = typeof LANDSCAPE;

const PORTRAIT: Layout = {
  world: { w: 640, h: 4730 },
  home: { x: 8, y: 20, w: 624, h: 2360 },
  base: { x: 18, y: 40, w: 604, h: 1170 },
  bridge: { x: 32, y: 150, w: 576, h: 1045 },
  pilots: { x: 44, y: 184, w: 360, h: 466 },
  bridgeRoster: { x: 44, y: 660, w: 556, h: 520 },
  window: { x: 330, y: 66, w: 276, h: 74 },
  holotable: { x: 510, y: 296 },
  solo: { x: 446, y: 372 },
  screen: { x: 420, y: 490, w: 176, h: 130 },
  skywalker: { x: 70, y: 128 },
  computer: { x: 18, y: 1230, w: 604, h: 620 },
  computerRoster: { x: 30, y: 1390, w: 582, h: 450 },
  terminal: { x: 52, y: 1260 },
  racks: { x: 380, y: 1290 },
  hangar: { x: 18, y: 1870, w: 604, h: 500 },
  falcon: { x: 400, y: 2020 },
  chewie: { x: 90, y: 2128 },
  grogu: { x: 70, y: 2478 },
  groguPilots: { x: 135, y: 2400, w: 485, h: 130 },
  falconRoster: { x: 30, y: 2150, w: 582, h: 80 },
  hangarPilots: { x: 30, y: 2240, w: 582, h: 120 },
  naboo: { x: 235, y: 2970, r: 80 },
  nabooRoster: { x: 20, y: 3080, w: 600, h: 440 },
  nabooPilots: { x: 335, y: 2890, w: 290, h: 170 },
  tatooine: { x: 235, y: 3640, r: 80 },
  tatooineRoster: { x: 20, y: 3750, w: 600, h: 500 },
  tatooinePilots: { x: 335, y: 3560, w: 290, h: 170 },
  gate: { x: 360, y: 2600, r: 24 },
  stray: { x: 500, y: 2600 },
  depot: { x: 18, y: 2584, w: 228, h: 136 },
  store: { x: 18, y: 2734, w: 228, h: 136 },
  lan: { x: 18, y: 4300, w: 604, h: 410 },
  lanRadar: { x: 540, y: 4370, r: 40 },
  lanRoster: { x: 30, y: 4416, w: 582, h: 286 },
};

let L: Layout = LANDSCAPE;

/** Where Sith lords and inquisitors stand, per place. */
function lordSpots(): Partial<Record<Place, { x: number; y: number }>> {
  return {
    bridge: { x: L.bridge.x + L.bridge.w - 25, y: L.solo.y + 60 },
    computer: { x: L.computer.x + L.computer.w - 20, y: L.computer.y + 120 },
    planet1: { x: L.naboo.x - 68, y: L.naboo.y + 97 },
    planet2: { x: L.tatooine.x - 68, y: L.tatooine.y + 97 },
    base: { x: L.window.x - 26, y: L.skywalker.y },
    hangar: { x: L.hangar.x + L.hangar.w - 30, y: L.hangar.y + 74 },
  };
}

/** What makes a container worth more than its name: stopped, a CVE that calls for something, an update. */
const needsLook = (c: Container) => c.status !== "running" || fixAction(c) !== null || c.update !== null;
const lookRank = (c: Container) => (c.status !== "running" ? 0 : fixUrgent(c) ? 1 : c.update ? 2 : 3);

/** Where the lanes from the gate end, per place. */
function placeAnchor(): Partial<Record<Place | "edge", { x: number; y: number }>> {
  return {
    bridge: L.holotable,
    computer: { x: L.terminal.x + 113, y: L.terminal.y + 150 },
    base: L.skywalker,
    planet1: L.naboo,
    planet2: L.tatooine,
    hangar: L.falcon,
    edge: { x: L.gate.x, y: L.gate.y - 90 },
  };
}

export interface SceneCallbacks {
  onPick: (pick: Pick | null) => void;
  onHover: (pick: Pick | null, clientX: number, clientY: number) => void;
}

interface ViewAnim {
  from: { x: number; y: number; zoom: number };
  to: { x: number; y: number; zoom: number };
  start: number;
}

export class Scene {
  private ctx: CanvasRenderingContext2D;
  private state: HoloState | null = null;
  private hits: Hit[] = [];
  private stars: { x: number; y: number; r: number; p: number }[] = [];
  private zoom = 1;
  private pan = { x: 0, y: 0 };
  private base = { scale: 1, x: 0, y: 0 };
  private hover: Pick | null = null;
  private selected: Pick | null = null;
  private dpr = 1;
  private lastFrame = 0;
  private lastInput = 0;
  private insetRight = 0;
  /** Text and row scale: bigger on phones and on small desktop screens. */
  private ts = 1;
  private drag: { x: number; y: number; px: number; py: number; moved: boolean } | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { dist: number; zoom: number } | null = null;
  private anim: ViewAnim | null = null;
  private stale = false;
  private reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** When each host that is down went down (from the event log). */
  private downSince = new Map<string, number>();
  private fitCache = new Map<string, string>();
  private widthCache = new Map<string, number>();
  private anchors: { lords: Partial<Record<Place, { x: number; y: number }>>; places: Partial<Record<Place | "edge", { x: number; y: number }>> } = { lords: {}, places: {} };
  /** Supply ships on their way: something was just deployed or came back. */
  private flights: { place: Place; start: number }[] = [];
  private lastEventAt = 0;
  /** What each tank and rack held the last time the map was seen with its tool answering, to notice when it is filled. */
  private fuel = new Map<string, Fuel[]>();
  /** The tanks and racks may have changed since the last frame. */
  private fuelNews = false;
  /** Tankers on their way or unloading. */
  private tankers = new Map<string, Refill & { start: number }>();

  private canvas: HTMLCanvasElement;
  private cb: SceneCallbacks;

  constructor(canvas: HTMLCanvasElement, cb: SceneCallbacks) {
    this.canvas = canvas;
    this.cb = cb;
    this.ctx = canvas.getContext("2d")!;
    for (let i = 0; i < 420; i++) {
      this.stars.push({ x: Math.random(), y: Math.random(), r: Math.random() < 0.08 ? 1.6 : 0.8, p: Math.random() * 6.28 });
    }
    window.matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", (e) => (this.reduced = e.matches));
    this.bindInput();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    requestAnimationFrame((ts) => this.loop(ts));
  }

  setState(state: HoloState): void {
    this.state = state;
    this.downSince.clear();
    for (const h of state.hosts) {
      if (h.up !== false) continue;
      const e = state.events.find((ev) => ev.kind === "host_down" && ev.subject === h.id);
      if (e) this.downSince.set(h.id, e.at);
    }
    this.launch(state);
    this.fuelNews = true;
    this.poke();
  }

  /** A ship for every machine where containers just appeared or came back. */
  private launch(state: HoloState): void {
    const newest = state.events[0]?.at ?? 0;
    if (this.lastEventAt && !this.reduced && !this.paused) {
      const hosts = new Set(state.events.filter((e) => e.at > this.lastEventAt && (e.kind === "container_new" || e.kind === "container_updated" || e.kind === "container_up" || e.kind === "host_up")).map((e) => e.host));
      let wait = 0;
      for (const id of hosts) {
        const place = id ? this.placeOf(id) : null;
        if (place && this.anchors.places[place]) this.flights.push({ place, start: performance.now() + 1000 * wait++ });
      }
    }
    this.lastEventAt = Math.max(1, newest, this.lastEventAt);
  }

  /**
   * A tanker for every tank or rack with more in it than before: one of its
   * limits started again. They leave one after another. Called from a frame, so
   * what is filled while nobody is looking waits for the map to be seen.
   */
  private refuel(): void {
    this.fuelNews = false;
    const now = performance.now();
    let start = Math.max(now, ...[...this.tankers.values()].map((trip) => trip.start + TANKER_GAP_S * 1000));
    for (const fill of refills(this.fuel, this.state?.quotas ?? [])) {
      if (this.reduced) continue;
      this.tankers.set(fuelKey(fill.tool, fill.place), { ...fill, start });
      start += TANKER_GAP_S * 1000;
    }
  }

  /** The machine you put in a place (settings), if any. */
  private idAt(place: Place): string | null {
    return this.state?.settings.hosts.find((h) => h.place === place)?.id ?? null;
  }

  private hostAt(place: Place): HostState | undefined {
    const id = this.idAt(place);
    return id ? this.state?.hosts.find((h) => h.id === id) : undefined;
  }

  private placeOf(id: string): Place | null {
    return this.state?.settings.hosts.find((h) => h.id === id)?.place ?? null;
  }

  /** A room title: "HANGAR · falcon", or "HANGAR · free" when nobody is there. */
  private placeTitle(title: string, place: Place): string {
    return `${title} · ${this.idAt(place) ?? t("placeFree")}`;
  }

  /** No fresh data for a while: the map is dimmed until it comes back. */
  setStale(stale: boolean): void {
    this.stale = stale;
  }

  setSelected(pick: Pick | null): void {
    this.selected = pick;
    this.poke();
  }

  /** Selects and brings into view (zooming in a little on desktop). */
  focus(pick: Pick | null): void {
    this.selected = pick;
    this.poke();
    if (!pick) return;
    const key = pickKey(pick);
    const hit = this.hits.find((h) => pickKey(h.pick) === key);
    if (!hit) return;
    const rect = this.canvas.getBoundingClientRect();
    const portrait = L === PORTRAIT;
    const zoom = !portrait && this.zoom < 1.5 ? 1.6 : this.zoom;
    const s = this.base.scale * zoom;
    const cx = hit.x + hit.w / 2;
    const cy = hit.y + hit.h / 2;
    const viewW = rect.width - this.insetRight;
    const targetX = viewW / 2;
    const targetY = portrait ? this.base.y + (rect.height - this.base.y) / 2 : (rect.height - 30) / 2;
    let x = targetX - this.base.x - cx * s;
    let y = targetY - this.base.y - cy * s;
    if (portrait) {
      x = this.pan.x;
      // already in view: leave the map where it is
      const top = this.base.y + this.pan.y + hit.y * s;
      const bottom = top + hit.h * s;
      if (top >= this.base.y && bottom <= rect.height - 8) return;
      ({ x, y } = this.clamped({ x, y }, zoom));
    }
    this.animateTo({ x, y, zoom });
  }

  zoomBy(factor: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const cx = rect.left + (rect.width - this.insetRight) / 2;
    const cy = rect.top + (L === PORTRAIT ? this.base.y + (rect.height - this.base.y) / 2 : rect.height / 2);
    this.zoomAt(cx, cy, this.zoom * factor);
    this.poke();
  }

  /** Reserve space on the right for the side panel when fitting the world. */
  setInsetRight(px: number): void {
    this.insetRight = px;
    this.resize();
  }

  resetView(): void {
    this.animateTo({ x: 0, y: 0, zoom: 1 });
  }

  /** Measure again (the header can change height when fonts load or the language changes). */
  relayout(): void {
    this.resize();
  }

  private poke(): void {
    this.lastInput = performance.now();
  }

  private animateTo(to: ViewAnim["to"]): void {
    if (this.reduced) {
      this.pan = { x: to.x, y: to.y };
      this.zoom = to.zoom;
      this.clampPan();
      return;
    }
    this.anim = { from: { ...this.pan, zoom: this.zoom }, to, start: performance.now() };
    this.poke();
  }

  private stepAnim(now: number): void {
    const a = this.anim;
    if (!a) return;
    const k = Math.min(1, (now - a.start) / 350);
    const e = 1 - (1 - k) ** 3;
    this.pan = { x: a.from.x + (a.to.x - a.from.x) * e, y: a.from.y + (a.to.y - a.from.y) * e };
    this.zoom = a.from.zoom + (a.to.zoom - a.from.zoom) * e;
    if (k >= 1) {
      this.anim = null;
      this.clampPan();
    }
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    const portrait = rect.width < 820;
    if ((L === PORTRAIT) !== portrait) {
      this.zoom = 1;
      this.pan = { x: 0, y: 0 };
    }
    L = portrait ? PORTRAIT : LANDSCAPE;
    this.anchors = { lords: lordSpots(), places: placeAnchor() };
    this.fitCache.clear();
    this.widthCache.clear();
    if (portrait) {
      this.ts = 1.45;
      // Full width, below the header; the areas scroll vertically.
      const header = document.querySelector(".hud-top")?.getBoundingClientRect().bottom ?? 92;
      this.base = { scale: rect.width / L.world.w, x: 0, y: header + 4 };
      this.clampPan();
      return;
    }
    const availW = Math.max(200, rect.width - this.insetRight);
    // The header and the priority strip float over the top of the map; the
    // world has an empty band of 80 units up there, so only reserve what overflows it.
    const hud = document.querySelector(".hud-top")?.getBoundingClientRect().bottom ?? 60;
    const fit = (top: number) => Math.min(availW / L.world.w, (rect.height - 30 - top) / L.world.h) * 0.98;
    let top = 0;
    let scale = fit(0);
    if (hud + 4 > 80 * scale) {
      top = hud + 4 - 80 * scale;
      scale = fit(top);
    }
    const availH = rect.height - 30 - top; // minus the ticker
    this.base = { scale, x: (availW - L.world.w * scale) / 2, y: top + (availH - L.world.h * scale) / 2 };
    // Small screens shrink the whole map: grow the text (and rows) so a 9-unit
    // label is still about 9.5 px on screen.
    this.ts = Math.max(1, Math.min(1.15, 9.5 / (9 * scale)));
  }

  private clamped(pan: { x: number; y: number }, zoom = this.zoom): { x: number; y: number } {
    if (L !== PORTRAIT) return pan;
    const rect = this.canvas.getBoundingClientRect();
    const scale = this.base.scale * zoom;
    const w = L.world.w * scale;
    const h = L.world.h * scale;
    const minX = Math.min(0, rect.width - w);
    const minY = Math.min(0, rect.height - 12 - this.base.y - h);
    return { x: Math.max(minX, Math.min(0, pan.x)), y: Math.max(minY, Math.min(0, pan.y)) };
  }

  /** On phones, keep the stacked map within reach: no scrolling past its ends. */
  private clampPan(): void {
    this.pan = this.clamped(this.pan);
  }

  private get scale(): number {
    return this.base.scale * this.zoom;
  }

  private toWorld(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (clientX - rect.left - this.base.x - this.pan.x) / this.scale,
      y: (clientY - rect.top - this.base.y - this.pan.y) / this.scale,
    };
  }

  private hitAt(clientX: number, clientY: number): Pick | null {
    const p = this.toWorld(clientX, clientY);
    for (let i = this.hits.length - 1; i >= 0; i--) {
      const h = this.hits[i];
      if (p.x >= h.x && p.x <= h.x + h.w && p.y >= h.y && p.y <= h.y + h.h) return h.pick;
    }
    return null;
  }

  private zoomAt(clientX: number, clientY: number, nextZoom: number): void {
    this.anim = null;
    const rect = this.canvas.getBoundingClientRect();
    const z = Math.max(L === PORTRAIT ? 1 : 0.6, Math.min(5, nextZoom));
    const sx = clientX - rect.left - this.base.x;
    const sy = clientY - rect.top - this.base.y;
    this.pan.x = sx - ((sx - this.pan.x) * z) / this.zoom;
    this.pan.y = sy - ((sy - this.pan.y) * z) / this.zoom;
    this.zoom = z;
    this.clampPan();
  }

  private bindInput(): void {
    const c = this.canvas;
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.poke();
      this.anim = null;
      if (L === PORTRAIT && !e.ctrlKey) {
        this.pan.y -= e.deltaY;
        this.clampPan();
        return;
      }
      this.zoomAt(e.clientX, e.clientY, this.zoom * Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    c.addEventListener("pointerdown", (e) => {
      this.poke();
      this.anim = null;
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: this.zoom };
        this.drag = null;
      } else {
        this.drag = { x: e.clientX, y: e.clientY, px: this.pan.x, py: this.pan.y, moved: false };
      }
    });
    c.addEventListener("pointermove", (e) => {
      this.poke();
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        this.zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, (this.pinch.zoom * dist) / this.pinch.dist);
        return;
      }
      if (this.drag) {
        const dx = e.clientX - this.drag.x;
        const dy = e.clientY - this.drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) this.drag.moved = true;
        if (this.drag.moved) {
          this.pan = { x: this.drag.px + dx, y: this.drag.py + dy };
          this.clampPan();
          return;
        }
      }
      if (e.pointerType === "touch") return; // no hover on touch screens: tap opens the details
      const pick = this.hitAt(e.clientX, e.clientY);
      this.hover = pick;
      c.style.cursor = pick ? "pointer" : "grab";
      this.cb.onHover(pick, e.clientX, e.clientY);
    });
    const end = (e: PointerEvent) => {
      const wasPinch = this.pinch !== null;
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      if (this.drag && !this.drag.moved && !wasPinch && e.type === "pointerup") {
        const pick = this.hitAt(e.clientX, e.clientY);
        this.selected = pick;
        this.cb.onPick(pick);
      }
      this.drag = null;
    };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
    c.addEventListener("pointerleave", () => {
      this.hover = null;
      this.cb.onHover(null, 0, 0);
    });
    c.addEventListener("dblclick", () => this.resetView());
  }

  /** Not drawn at all (text mode). */
  paused = false;

  private loop(ts: number): void {
    requestAnimationFrame((n) => this.loop(n));
    if (this.paused) return;
    // 30 fps while someone is looking around, 12 when the map is just sitting there.
    const idle = ts - this.lastInput > 8000 && !this.anim && !this.walking && !this.flights.length && !this.tankers.size;
    const fps = this.reduced && idle ? 4 : idle ? 12 : 30;
    if (ts - this.lastFrame < 1000 / fps - 2) return;
    this.lastFrame = ts;
    this.stepAnim(ts);
    if (this.fuelNews) this.refuel();
    this.draw(this.reduced ? 0 : ts / 1000);
  }

  // --- drawing ---------------------------------------------------------------

  /** A stepped on/off blink; always on when motion is reduced. */
  private blink(time: number, hz: number, offset = 0): boolean {
    return this.reduced || Math.floor(time * hz + offset) % 2 === 0;
  }

  private draw(time: number): void {
    const { ctx } = this;
    const W = this.canvas.width;
    const H = this.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = "#04050c";
    ctx.fillRect(0, 0, W, H);
    for (const s of this.stars) {
      const a = this.reduced ? 0.6 : 0.35 + 0.65 * Math.abs(Math.sin(time * 0.6 + s.p));
      ctx.fillStyle = `rgba(210,225,255,${(a * 0.8).toFixed(2)})`;
      const sx = Math.round(((s.x * W + this.pan.x * 0.15 * this.dpr) % W + W) % W);
      const sy = Math.round(((s.y * H + this.pan.y * 0.15 * this.dpr) % H + H) % H);
      const r = Math.max(1, Math.round(s.r * this.dpr));
      ctx.fillRect(sx, sy, r, r);
    }

    const s = this.scale * this.dpr;
    ctx.setTransform(s, 0, 0, s, (this.base.x + this.pan.x) * this.dpr, (this.base.y + this.pan.y) * this.dpr);
    this.hits = [];

    this.drawNebulae();
    const st = this.state;

    this.drawLanes(time, this.hostAt("planet1"), this.hostAt("planet2"));
    this.drawGate(time);
    this.drawHome(time);
    this.drawPipes();
    this.drawTankers();
    for (const place of FUEL_PLACES) this.drawFuel(place, time);
    this.drawPlanets(time);
    this.drawLanRoom(time);

    if (st) {
      this.drawRoster(this.hostAt("bridge"), L.bridgeRoster, time);
      this.drawRoster(this.hostAt("computer"), L.computerRoster, time);
      this.drawRoster(this.hostAt("planet1"), L.nabooRoster, time);
      this.drawRoster(this.hostAt("planet2"), L.tatooineRoster, time);
      this.drawRoster(this.hostAt("hangar"), L.falconRoster, time);
      this.drawLanRoster(st.lan, time);
      this.drawAllPilots(st.sessions, time);
      this.drawThreats(st.hosts);
      this.drawStray(st.strayAlerts, time);
      this.drawSmokes(st.hosts, time);
      this.drawFlights();
    } else {
      this.label("…", L.holotable.x, L.holotable.y - 60, HOLO, 18, "center");
    }
    this.drawHighlights(time);
    if (this.stale) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "rgba(4,5,12,0.55)";
      ctx.fillRect(0, 0, W, H);
    }
  }

  private hit(box: Box, pick: Pick): void {
    this.hits.push({ ...box, pick });
  }

  /** Labels use two weights only: 600 (text) and 800 (names, titles). */
  private label(text: string, x: number, y: number, color: string, size = 11, align: CanvasTextAlign = "left", weight: 600 | 800 = 600): void {
    const { ctx } = this;
    ctx.font = `${weight} ${size * this.ts}px ${FONT}`;
    ctx.textAlign = align;
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "rgba(0,0,0,0.65)";
    ctx.fillText(text, x + 1, y + 1);
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  /** True when text of this world size would be too small to read on screen. */
  private tooSmall(size: number): boolean {
    return size * this.ts * this.scale < 6.5;
  }

  /** A rectangle snapped to whole device pixels. */
  private snapRect(x: number, y: number, w: number, h: number): void {
    const m = this.ctx.getTransform();
    const x0 = Math.round(m.a * x + m.e);
    const y0 = Math.round(m.d * y + m.f);
    const x1 = Math.round(m.a * (x + w) + m.e);
    const y1 = Math.round(m.d * (y + h) + m.f);
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.fillRect(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
    this.ctx.restore();
  }

  /** A backdrop of CELL-sized (or `cell`-sized) pixels, stretched over a world rectangle. */
  private backdrop(img: HTMLCanvasElement, box: Box): void {
    this.ctx.imageSmoothingEnabled = false;
    this.ctx.drawImage(img, box.x, box.y, box.w, box.h);
  }

  private drawNebulae(): void {
    if (L === PORTRAIT) return; // the stacked layout is busy enough
    this.backdrop(nebulaArt(), NEBULA);
  }

  /**
   * The largest cell that keeps a sprite within `maxH` world units, as world
   * units per cell: whole device pixels, unless that would leave it tiny (draw
   * it with fit = 0 then, so the size is kept).
   */
  private cellFor(name: SpriteName, maxH: number): number {
    const s = this.scale * this.dpr;
    const exact = (maxH * s) / spriteSize(name).h;
    return (exact < 2 ? Math.max(1, Math.floor(exact * 4) / 4) : Math.floor(exact)) / s;
  }

  private textWidth(text: string, size: number, weight: 600 | 800): number {
    const key = `${weight}|${size}|${text}`;
    let w = this.widthCache.get(key);
    if (w === undefined) {
      this.ctx.font = `${weight} ${size * this.ts}px ${FONT}`;
      w = this.ctx.measureText(text).width;
      if (this.widthCache.size > 3000) this.widthCache.clear();
      this.widthCache.set(key, w);
    }
    return w;
  }

  private room(box: Box, title: string, h: HostState | undefined, theme: RoomTheme, wall: string, lights?: boolean | null): void {
    const { ctx } = this;
    const up = lights !== undefined ? lights : (h?.up ?? null);
    const at = (p: { x: number; y: number }, r: number, color: [number, number, number]) => ({ x: p.x - box.x, y: p.y - box.y, r, color });
    const pools =
      theme === "bridge" ? [at(L.holotable, 230, [14, 52, 66])]
      : theme === "computer" ? [at({ x: L.terminal.x + 26, y: L.terminal.y + 60 }, 170, [64, 14, 12])]
      : theme === "hangar" ? [at({ x: L.falcon.x - 60, y: L.falcon.y }, 150, [10, 30, 34])]
      : theme === "lan" ? [at(L.lanRadar, 130, [8, 50, 34])]
      : [at({ x: L.window.x + L.window.w / 2, y: L.window.y + 60 }, 260, [26, 22, 48])];
    this.backdrop(roomArt(theme, box.w, box.h, pools, theme === "hangar" ? { x: L.falcon.x - box.x, y: L.falcon.y - box.y, r: 92 } : undefined), box);
    ctx.fillStyle = up === false ? "#ef3b30" : wall;
    const t = 4;
    this.snapRect(box.x - t / 2, box.y - t / 2, box.w + t, t);
    this.snapRect(box.x - t / 2, box.y + box.h - t / 2, box.w + t, t);
    this.snapRect(box.x - t / 2, box.y - t / 2, t, box.h + t);
    this.snapRect(box.x + box.w - t / 2, box.y - t / 2, t, box.h + t);
    // wall lights
    ctx.fillStyle = up === false ? "#ef3b30" : up === null ? "#6b7482" : "#5cff8a";
    for (let x = box.x + 14; x < box.x + box.w - 10; x += 60) this.snapRect(x, box.y - 1, 6, 2);
    this.label(title, box.x + 10, box.y + 15, up === false ? "#ff8a80" : HOLO, 11, "left", 800);
    if (up === false && h) this.downLabel(h.id, box.x + box.w - 10, box.y + 16, "right");
  }

  /** "DOWN 12 min ago", big and red, next to a host that stopped answering. */
  private downLabel(id: string, x: number, y: number, align: CanvasTextAlign): void {
    const since = this.downSince.get(id);
    this.label(`${t("down").toUpperCase()}${since ? ` · ${ago(since)}` : ""}`, x, y, "#ff5a4f", 13, align, 800);
  }

  private drawHome(time: number): void {
    const { ctx } = this;
    const st = this.state;

    // The whole home complex: a dashed outline made of short snapped dashes.
    ctx.fillStyle = "rgba(127,227,255,0.25)";
    const { x: hx, y: hy, w: hw, h: hh } = L.home;
    for (let x = hx; x < hx + hw; x += 12) {
      this.snapRect(x, hy, 6, 1.5);
      this.snapRect(x, hy + hh, 6, 1.5);
    }
    for (let y = hy; y < hy + hh; y += 12) {
      this.snapRect(hx, y, 1.5, 6);
      this.snapRect(hx + hw, y, 1.5, 6);
    }
    this.label(t("home"), hx + 6, hy - 6, "rgba(127,227,255,0.6)", 12, "left", 800);

    // The base: its walls are a machine (the Jedi); the bridge lives inside it.
    const hostPick = (id: string | null): Pick | null => (id ? { type: "host", id } : null);
    const hitIf = (box: Box, id: string | null) => {
      const pick = hostPick(id);
      if (pick) this.hit(box, pick);
    };
    const baseId = this.idAt("base");
    const sky = this.hostAt("base");
    this.room(L.base, this.placeTitle(t("baseSkywalker"), "base"), sky, "base", "#4a5468", baseId ? undefined : null);
    this.backdrop(windowArt(L.window.w, L.window.h), L.window);
    hitIf({ x: L.base.x, y: L.base.y, w: L.base.w, h: 24 }, baseId);
    const skyBob = !this.reduced && Math.floor(time * 1.2) % 2 ? -1 : 0;
    const skyBox = drawSprite(ctx, "skywalker", L.skywalker.x, L.skywalker.y + skyBob * 3.5, 3.5, !baseId ? "ghost" : sky?.up === false ? "grey" : "normal");
    hitIf(skyBox, baseId);
    if (baseId) {
      this.label(baseId, L.skywalker.x + 32, L.skywalker.y - 44, "#e6e8ec", 12, "left", 800);
      this.badge(sky, L.skywalker.x + 32, L.skywalker.y - 34);
    }

    // Command bridge: a machine standing at the holotable.
    const bridgeId = this.idAt("bridge");
    const solo = this.hostAt("bridge");
    this.room(L.bridge, this.placeTitle(t("bridge"), "bridge"), solo, "bridge", "#5d7aa8", bridgeId ? undefined : null);
    hitIf({ x: L.bridge.x, y: L.bridge.y, w: L.bridge.w, h: 24 }, bridgeId);
    this.drawHolotable(time);
    const soloBox = drawSprite(ctx, "solo", L.solo.x, L.solo.y, 4, !bridgeId ? "ghost" : solo?.up === false ? "grey" : "normal");
    hitIf(soloBox, bridgeId);
    if (bridgeId) {
      this.label(bridgeId, L.solo.x, L.solo.y + 16, "#e6e8ec", 13, "center", 800);
      this.badge(solo, L.solo.x - 32, L.solo.y + 24);
      this.drawScreen(bridgeId);
    }

    // Computer room: a machine of its own (not inside the base).
    const compId = this.idAt("computer");
    const sn = this.hostAt("computer");
    this.room(L.computer, this.placeTitle(t("computerRoom"), "computer"), sn, "computer", "#7a4a6a", compId ? undefined : null);
    this.drawRacks(time, sn);
    hitIf({ x: L.computer.x, y: L.computer.y, w: L.computer.w, h: 24 }, compId);
    const term = this.drawTerminal(time, Boolean(compId) && sn?.up !== false);
    hitIf(term, compId);
    if (compId) {
      this.label(compId, L.terminal.x + 62, L.terminal.y + 30, "#e6e8ec", 12, "left", 800);
      this.badge(sn, L.terminal.x + 62, L.terminal.y + 40);
    }

    // Hangar: the ship, with its copilot aboard.
    const hangarId = this.idAt("hangar");
    const fa = this.hostAt("hangar");
    this.room(L.hangar, this.placeTitle(t("hangar"), "hangar"), fa, "hangar", "#56705a", hangarId ? undefined : null);
    hitIf({ x: L.hangar.x, y: L.hangar.y, w: L.hangar.w, h: 24 }, hangarId);
    const ship = this.drawFalcon(time, fa, hangarId);
    hitIf(ship, hangarId);
    if (hangarId) this.badge(fa, L.hangar.x + 12, L.hangar.y + 32, true);
    const podId = this.idAt("pod");
    this.drawGrogu(time, podId, Boolean(this.hostAt("pod")?.up) || (st?.lan ?? []).some((d) => d.online && podId !== null && d.host === podId) || (st?.sessions ?? []).some((s) => this.pilotBox(s.host) === L.groguPilots && s.state !== "ended" && s.state !== "offline"));
  }

  /** Grogu is the laptop: it comes and goes, so it floats in its own pod, outside every room. */
  private drawGrogu(time: number, id: string | null, active: boolean): void {
    const { ctx } = this;
    const k = this.ts;
    const { x, y } = L.grogu;
    const bob = this.reduced ? 0 : Math.floor(time * 1.6) % 2 ? -2 : 0;
    const py = y + bob;
    drawPixels(ctx, podGlowArt(active), x, py + 10 * k, CELL * k, { anchor: "center" });
    const sprite = drawSprite(ctx, "grogu", x, py - 2 * k, 3 * k, active ? "normal" : "ghost");
    ctx.globalAlpha = active ? 1 : 0.6;
    drawPixels(ctx, podArt(active), x, py + 8 * k, CELL * k);
    ctx.globalAlpha = 1;
    if (id) this.hit({ x: x - 26 * k, y: sprite.y, w: 52 * k, h: py + 8 * k - sprite.y }, { type: "host", id });
    const pod = this.hostAt("pod");
    if (id && pod?.cpu !== null && pod?.up) this.badge(pod, x - 38 * k, py + 30 * k);
    this.label(id ?? t("placeFree"), x, py + 22 * k, active ? "#e6e8ec" : "rgba(230,232,236,0.5)", 11, "center", 800);
  }

  /** The bridge's wall screen: 24 h of CPU and RAM, and when the disk fills up. */
  private drawScreen(id: string): void {
    const { ctx } = this;
    const { x, y, w, h } = L.screen;
    const k = this.ts;
    const trend = trendOf(id);
    if (!trend) return;
    ctx.fillStyle = "#22283a";
    this.snapRect(x - 4, y - 4, w + 8, h + 8);
    ctx.fillStyle = "#07131f";
    this.snapRect(x, y, w, h);
    const said = trend.forecast ? t("diskFull").replace("{d}", String(trend.forecast.days)) : trend.forecastAt !== null ? t("diskSteady") : "";
    const note = [said, forecastNote(trend)].filter(Boolean).join(" · ");
    const footer = 14 * k;
    const lane = (h - footer) / 2;
    const chart = (values: (number | null)[], name: string, top: number, color: string) => {
      const colW = (w - 8) / values.length;
      const maxH = lane - 13 * k;
      ctx.fillStyle = color;
      values.forEach((v, i) => {
        if (v === null) return;
        const bh = Math.max(1, Math.min(1, v) * maxH);
        this.snapRect(x + 4 + i * colW, top + lane - bh, colW, bh);
      });
      this.label(`${name} · 24 h`, x + 5, top + 10 * k, "rgba(230,232,236,0.75)", 8.5);
    };
    chart(trend.cpu, t("cpu"), y, "rgba(127,227,255,0.7)");
    chart(trend.mem, t("ram"), y + lane, "rgba(92,255,138,0.45)");
    this.fitText(note, x + 5, y + h - 4 * k, w - 8, trend.forecast && trend.forecast.days < 30 ? "#ffb02e" : "rgba(169,178,191,0.9)", 8.5);
    this.hit({ x, y, w, h }, { type: "host", id });
  }

  /** Two racks by the computer: one light per container, green while it runs. */
  private drawRacks(time: number, h: HostState | undefined): void {
    const { ctx } = this;
    const units = h?.containers ?? [];
    const { x, y } = L.racks;
    for (let r = 0; r < 2; r++) {
      const rx = x + r * 30;
      ctx.fillStyle = "#14141c";
      this.snapRect(rx - 2, y - 2, 28, 96);
      ctx.fillStyle = "#2f2836";
      this.snapRect(rx, y, 24, 92);
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = "#1a1520";
        this.snapRect(rx + 3, y + 5 + i * 7, 18, 4);
        const c = units[r * 12 + i];
        if (!c) continue;
        const on = h?.up !== false && h?.containersStale === null && c.status === "running";
        ctx.fillStyle = !on ? "#ef3b30" : this.reduced || Math.floor(time * 2.5 + i * 1.9 + r) % 4 ? "#5cff8a" : "#2b7a45";
        this.snapRect(rx + 5, y + 6 + i * 7, 3, 2);
      }
    }
  }

  /** Puffs over a machine whose CPU is flat out. */
  private drawSmokes(hosts: HostState[], time: number): void {
    const spots: Partial<Record<Place, { x: number; y: number }>> = {
      base: { x: L.skywalker.x, y: L.skywalker.y - 62 },
      bridge: { x: L.solo.x, y: L.solo.y - 80 },
      computer: { x: L.terminal.x + 26, y: L.terminal.y },
      hangar: { x: L.falcon.x - 40, y: L.falcon.y - 50 },
      planet1: { x: L.naboo.x + 30, y: L.naboo.y - 66 },
      planet2: { x: L.tatooine.x + 30, y: L.tatooine.y - 66 },
    };
    for (const h of hosts) {
      const place = this.placeOf(h.id);
      const spot = place ? spots[place] : undefined;
      if (!spot || h.up === false || (h.cpu ?? 0) <= SMOKE_AT) continue;
      for (let i = 0; i < 5; i++) {
        const f = this.reduced ? i / 5 : (time * 0.35 + i / 5) % 1;
        const size = 4 + Math.floor(f * 4) * 2;
        this.ctx.fillStyle = `rgba(170,176,190,${(0.5 * (1 - f)).toFixed(2)})`;
        this.snapRect(spot.x + Math.round(Math.sin(f * 5 + i) * 5) - size / 2, spot.y - f * 34 - size / 2, size, size);
      }
    }
  }

  private drawFlights(): void {
    const now = performance.now();
    this.flights = this.flights.filter((f) => now - f.start < FLIGHT_S * 1000);
    for (const f of this.flights) {
      const to = this.anchors.places[f.place];
      const k = (now - f.start) / (FLIGHT_S * 1000);
      if (!to || k < 0) continue;
      const e = 1 - (1 - k) ** 2;
      const x = L.gate.x + (to.x - L.gate.x) * e;
      const y = L.gate.y + (to.y - L.gate.y) * e - Math.sin(e * Math.PI) * 40;
      this.ctx.globalAlpha = Math.min(1, k * 8, (1 - k) * 6);
      const left = to.x < L.gate.x;
      for (let i = 1; i <= 4; i++) {
        this.ctx.fillStyle = `rgba(127,227,255,${(0.5 - i * 0.1).toFixed(2)})`;
        this.snapRect(x + (left ? 1 : -1) * (18 + i * 8), y - 12, 5, 3);
      }
      drawSprite(this.ctx, "shuttle", x, y, 3, "normal", left);
      this.ctx.globalAlpha = 1;
    }
  }

  private fuelBox(place: FuelPlace): Box {
    return place === "tanks" ? L.depot : L.store;
  }

  /** The middle of the floor under each tank or rack, by tool. */
  private fuelSpots(place: FuelPlace): { quota: Quota; x: number; y: number }[] {
    const { x, y, w, h } = this.fuelBox(place);
    const list = this.state?.quotas ?? [];
    return list.map((quota, i) => ({ quota, x: x + 4 + ((w - 8) * (i + 0.5)) / list.length, y: y + h - 27 * this.ts }));
  }

  /** The size of a cell of a tank or rack as `drawPixels` will draw it, in world units. */
  private tankCell(): number {
    const s = this.scale * this.dpr;
    const exact = CELL * s;
    const whole = Math.max(1, Math.round(exact));
    return (Math.abs(whole - exact) / exact > TANK_FIT ? exact : whole) / s;
  }

  /** The pipes from the depot up to the bridge, whose pilots spend it; to home's floor on phones. */
  private drawPipes(): void {
    if (!this.state?.quotas.length) return;
    const { x, y } = L.depot;
    const pipe = (px: number, from: number) => {
      this.ctx.fillStyle = "#14141c";
      this.snapRect(px - 1, from, 7, y - from);
      this.ctx.fillStyle = "#6b7482";
      this.snapRect(px, from, 5, y - from);
    };
    // and from the store to the depot
    this.ctx.fillStyle = "#6b7482";
    if (L === PORTRAIT) this.snapRect(x + 109, y + L.depot.h, 5, L.store.y - y - L.depot.h);
    else for (const f of [0.4, 0.55]) this.snapRect(x + L.depot.w, y + L.depot.h * f, L.store.x - x - L.depot.w, 5);
    if (L === PORTRAIT) return pipe(x + 109, L.home.y + L.home.h); // between the pod's gauges and its pilots
    for (const px of [x + 52, x + 72]) pipe(px, L.bridge.y + L.bridge.h + 2);
  }

  /**
   * The fuel of each AI tool, which goes down as its quota is spent: the depot
   * has a tank for its 5 hours; the store, a rack of ten barrels for its week. Grey
   * when it does not answer or has no such limit.
   */
  private drawFuel(place: FuelPlace, time: number): void {
    const spots = this.fuelSpots(place);
    if (!spots.length) return;
    const { ctx } = this;
    const k = this.ts;
    const { x, y, w, h } = this.fuelBox(place);
    ctx.fillStyle = "#0b1222";
    this.snapRect(x, y, w, h);
    ctx.fillStyle = "#4a5468";
    this.snapRect(x - 2, y - 2, w + 4, 3);
    this.snapRect(x - 2, y + h - 1, w + 4, 3);
    this.snapRect(x - 2, y - 2, 3, h + 4);
    this.snapRect(x + w - 1, y - 2, 3, h + 4);
    this.label(fuelTitle(this.state?.quotas ?? [], place), x + w / 2, y + 14 * k, HOLO, 9, "center", 800);

    // tanks and racks are as high as ten whole shelves that fit
    const shelf = Math.max(3, Math.floor(((h - 47 * k) / this.tankCell() - rackHeight(0)) / RACK.shelves));
    const now = performance.now();
    for (const { quota, x: tx, y: ty } of spots) {
      const known = !quota.error;
      // what it held, until the tanker unloads
      const trip = this.tankers.get(fuelKey(quota.tool, place));
      const done = trip ? Math.min(1, Math.max(0, (now - trip.start) / 1000 - TANKER_S) / FILLING_S) : 1;
      const levels = fuelOf(quota, place).map(({ scope, left }) => {
        const from = trip?.from.find((f) => f.scope === scope)?.left ?? left;
        return from + (left - from) * done;
      });
      const lit = known && levels.length > 0;
      if (place === "tanks") this.drawTank(tx, ty, rackHeight(shelf), levels, lit, time);
      else this.drawRack(tx, ty, shelf, levels, lit);
      const low = known && levels.some((v) => quotaLevel(v) === "crit");
      const text = known ? tankText(levels) : "?";
      this.label(text, tx, ty + 21 * k, text === "?" ? "#ffb02e" : low ? (this.blink(time, 2) ? "#ff8a80" : "rgba(255,138,128,0.5)") : "#e6e8ec", 9, "center", 800);
      this.label(quota.tool, tx, ty + 10 * k, "rgba(230,232,236,0.75)", 8.5, "center");
    }
    this.hit({ x, y, w, h }, { type: "quotas" });
  }

  /** A tank `cells` high standing on (x, y), with a column for each level. */
  private drawTank(x: number, y: number, cells: number, levels: number[], known: boolean, time: number): void {
    const { ctx } = this;
    const box = drawPixels(ctx, tankArt(cells, known), x, y, CELL, { fit: TANK_FIT });
    const cell = box.w / TANK.w;
    const { glass } = TANK;
    const rows = cells - 5 - glass.y;
    const colW = (glass.w * cell) / Math.max(1, levels.length);
    levels.forEach((level, i) => {
      const lit = level > 0 ? Math.max(1, Math.round(level * rows)) : 0;
      if (!lit) return;
      const [color, light] = FUEL_COLORS[known ? quotaLevel(level) : "unknown"];
      const gx = box.x + glass.x * cell + i * colW;
      const top = box.y + (glass.y + rows - lit) * cell;
      ctx.fillStyle = color;
      this.snapRect(gx, top, colW, lit * cell);
      ctx.fillStyle = light;
      // the surface laps from side to side
      const lap = this.reduced || !known ? 0 : Math.floor(time * 1.5 + i) % 2;
      this.snapRect(gx + (lap * colW) / 2, top, colW / 2, cell);
      this.snapRect(gx + cell, top, cell, lit * cell);
    });
    // a wall between groups of models
    ctx.fillStyle = "#14141c";
    for (let i = 1; i < levels.length; i++) this.snapRect(box.x + glass.x * cell + i * colW - cell / 2, box.y + glass.y * cell, cell, rows * cell);
  }

  /** A rack with shelves of `shelf` cells standing on (x, y): a barrel for each tenth left, a column for each level. */
  private drawRack(x: number, y: number, shelf: number, levels: number[], known: boolean): void {
    const { ctx } = this;
    const { inner, shelves } = RACK;
    const box = drawPixels(ctx, rackArt(shelf, known), x, y, CELL, { fit: TANK_FIT });
    const cell = box.w / RACK.w;
    const colW = (inner.w * cell) / Math.max(1, levels.length);
    levels.forEach((level, i) => {
      const [color, light] = FUEL_COLORS[known ? quotaLevel(level) : "unknown"];
      const bx = box.x + inner.x * cell + i * colW + cell / 2;
      const bw = colW - cell;
      for (let n = 0; n < Math.ceil(level * shelves - 1e-6); n++) {
        const by = box.y + (inner.y + (shelves - 1 - n) * shelf) * cell;
        ctx.fillStyle = color;
        this.snapRect(bx, by, bw, (shelf - 1) * cell);
        ctx.fillStyle = light;
        this.snapRect(bx, by, bw, cell);
        // the hoops
        ctx.fillStyle = "rgba(20,20,28,0.55)";
        for (const f of [0.25, 0.75]) this.snapRect(bx + bw * f - cell / 2, by, cell, (shelf - 1) * cell);
      }
    });
  }

  /** Where a tanker stops to fill a tank or rack: over it, or beside the store on phones, where the depot is on top; and its hose. */
  private dock(place: FuelPlace, spotX: number): { x: number; y: number; hose: Box } {
    if (L === PORTRAIT && place === "store") {
      const side = L.store.x + L.store.w;
      // each tool at its own height, so that one can come while another unloads
      const y = L.store.y + (L.store.h * (spotX - L.store.x)) / L.store.w;
      return { x: side + 48, y, hose: { x: side, y: y - 12, w: 20, h: 3 } };
    }
    const y = this.fuelBox(place).y - 12;
    return { x: spotX, y, hose: { x: spotX - 1.5, y: y - 2, w: 3, h: 14 } };
  }

  /** A tanker comes from the gate, stops by its tank or rack while it unloads, and leaves the way it came, a bit higher. */
  private drawTankers(): void {
    const { ctx } = this;
    const now = performance.now();
    for (const [key, trip] of this.tankers) {
      const spot = this.fuelSpots(trip.place).find((s) => s.quota.tool === trip.tool);
      const s = (now - trip.start) / 1000;
      if (!spot || s > TANKER_S * 2 + FILLING_S) {
        this.tankers.delete(key);
        continue;
      }
      if (s < 0) continue; // waiting for its turn
      const going = s < TANKER_S;
      const away = Math.max(0, s - TANKER_S - FILLING_S) / TANKER_S;
      const e = going ? 1 - (1 - s / TANKER_S) ** 2 : 1 - away ** 2;
      const to = this.dock(trip.place, spot.x);
      // first along home, then under it: never over a room
      const down = Math.abs(to.y - L.gate.y);
      const gone = (down + Math.abs(to.x - L.gate.x)) * e;
      const y = L.gate.y + Math.sign(to.y - L.gate.y) * Math.min(down, gone) - 20 * Math.min(1, away * 5);
      const x = L.gate.x + Math.sign(to.x - L.gate.x) * Math.max(0, gone - down);
      ctx.globalAlpha = Math.min(1, s * 2, (1 - away) * 5);
      if (!going && !away) {
        ctx.fillStyle = Math.floor(now / 150) % 2 ? "#5cff8a" : "#3fcf6e";
        this.snapRect(to.hose.x, to.hose.y, to.hose.w, to.hose.h);
      }
      drawSprite(ctx, "tanker", x, y, 3, "normal", going ? to.x < L.gate.x : to.x >= L.gate.x);
      ctx.globalAlpha = 1;
    }
  }

  /** Small gauges: CPU, RAM, disk (GPU too for the ship), and the tunnel if there is one. */
  private badge(h: HostState | undefined, x: number, y: number, gpu = false): void {
    const { ctx } = this;
    const rows: [string, number | null, number | null][] = [
      [t("cpu"), h?.cpu ?? null, null],
      [t("ram"), h?.mem ?? null, h ? memNormal(this.state, h.id) : null],
      [t("disk"), h?.disk ?? null, null],
    ];
    if (gpu) rows.push([t("gpu"), h?.gpu?.load ?? null, null]);
    const k = this.ts;
    const dim = h?.up === false;
    rows.forEach(([name, v, normal], i) => {
      const yy = y + i * 10 * k;
      this.label(name.slice(0, 3).toUpperCase(), x, yy + 7 * k, "rgba(230,232,236,0.7)", 9, "left", 600);
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      this.snapRect(x + 26 * k, yy + 1 * k, 50 * k, 6 * k);
      if (v !== null) {
        ctx.fillStyle = dim ? "#6b7482" : { crit: "#ef3b30", warn: "#ffb02e", "": "#5cff8a" }[gaugeLevel(v, normal)];
        this.snapRect(x + 26 * k, yy + 1 * k, Math.max(1, 50 * k * Math.min(1, v)), 6 * k);
      }
    });
    if (h?.tunnelConnections !== null && h?.tunnelConnections !== undefined) {
      const n = h.tunnelConnections;
      this.label(`☍ ${t("tunnel")} ×${n}`, x, y + (rows.length * 10 + 8) * k, n ? "rgba(127,227,255,0.75)" : "#ff5a4f", 9, "left", n ? 600 : 800);
    }
  }

  private drawHolotable(time: number): void {
    const { ctx } = this;
    const { x, y } = L.holotable;
    // hologram cone: stepped bands, plus a scan line sweeping up every 2 s
    const rows = 53;
    const scan = this.reduced ? -1 : Math.floor(((time % 2) / 2) * rows);
    for (let j = 0; j < rows; j++) {
      const f = j / rows;
      const half = 30 + 40 * f;
      const a = j === scan || j === scan - 1 ? 0.38 : f < 0.33 ? 0.2 : f < 0.66 ? 0.12 : 0.06;
      ctx.fillStyle = `rgba(127,227,255,${a})`;
      this.snapRect(x - half, y - 6 - j * 2, half * 2, 2);
    }
    // a two-arm spiral galaxy turning slowly, brightest near the core
    const cy = y - 68;
    for (let arm = 0; arm < 2; arm++) {
      for (let i = 0; i < 30; i++) {
        const a = i * 0.3 + arm * Math.PI + time * 0.35;
        const r = 5 + i * 1.25;
        const px = Math.round((x + Math.cos(a) * r) / 2) * 2;
        const py = Math.round((cy + Math.sin(a) * r * 0.38) / 2) * 2;
        ctx.fillStyle = i < 10 ? "rgba(220,250,255,0.95)" : i < 20 ? "rgba(127,227,255,0.75)" : "rgba(127,227,255,0.4)";
        this.snapRect(px, py, 2, 2);
      }
    }
    ctx.fillStyle = "#ffffff";
    this.snapRect(x - 3, cy - 3, 6, 6);
    // the table itself
    drawPixels(ctx, tableArt(), x - TABLE.w, y - 20, CELL, { anchor: "topleft", fit: 0.15 });
  }

  private drawTerminal(time: number, alive: boolean): Box {
    const { ctx } = this;
    const { x, y } = L.terminal;
    ctx.fillStyle = "#14141c";
    this.snapRect(x - 2, y - 2, 56, 124);
    ctx.fillStyle = "#2a2c38";
    this.snapRect(x, y, 52, 120);
    ctx.fillStyle = "#3a3c4a";
    this.snapRect(x + 4, y + 4, 44, 112);
    // blinking racks
    for (let i = 0; i < 9; i++) {
      const on = alive && (this.reduced ? i % 2 === 0 : Math.floor(time * 3 + i * 1.7) % 3 !== 0);
      ctx.fillStyle = on ? (i % 3 ? "#5cff8a" : HOLO) : "#14141c";
      this.snapRect(x + 10, y + 48 + i * 7, 4, 3);
      ctx.fillStyle = "#1c1e28";
      this.snapRect(x + 18, y + 48 + i * 7, 24, 3);
    }
    // the red eye, breathing in three steps
    const level = !alive ? 0 : this.reduced ? 2 : ([1, 2, 2, 1] as const)[Math.floor(time * 2) % 4];
    drawPixels(ctx, eyeArt(level), x + 26, y + 24, CELL * 1.25, { anchor: "center" });
    return { x, y, w: 52, h: 120 };
  }

  private drawFalcon(time: number, h: HostState | undefined, id: string | null): Box {
    const { ctx } = this;
    const { x, y } = L.falcon;
    const alive = h?.up !== false;
    const load = Math.max(h?.cpu ?? 0, h?.gpu?.load ?? 0);
    // engine: four blue bars behind the hull, one more lit per quarter of load
    const lit = alive ? Math.max(1, Math.ceil(load * 4)) : 0;
    const flicker = !this.reduced && Math.floor(time * 8) % 2 ? 1 : 0;
    for (let i = 0; i < 4; i++) {
      const on = i < lit;
      ctx.fillStyle = on ? (i === lit - 1 && flicker ? "#bff3ff" : HOLO) : "rgba(127,227,255,0.12)";
      this.snapRect(x - 80 - i * 8, y - 20 + i * 2, 4, 40 - i * 4);
    }
    const left = x - FALCON.cx * CELL;
    const top = y - FALCON.cy * CELL;
    const hull = drawPixels(ctx, falconArt(alive), left, top, CELL, { anchor: "topleft", fit: 0.15 });
    // the porthole: lit glass while the ship is up
    const cell = hull.w / FALCON.w;
    const ph = { x: hull.x + (FALCON.porthole.x + 0.5) * cell, y: hull.y + (FALCON.porthole.y + 0.5) * cell, r: (FALCON.porthole.r - 1.5) * cell };
    ctx.fillStyle = alive ? "#3f8fb0" : "#3a4048";
    ctx.beginPath();
    ctx.arc(ph.x, ph.y, ph.r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = alive ? "#a8ecff" : "#4a5058";
    this.snapRect(ph.x - ph.r * 0.5, ph.y - ph.r * 0.5, ph.r * 0.5, ph.r * 0.35);
    // the copilot stands on the hangar floor, by the ship
    const copilot = this.idAt("copilot");
    if (copilot) {
      const ch = this.state?.hosts.find((hh) => hh.id === copilot);
      const box = drawSprite(ctx, "chewie", L.chewie.x, L.chewie.y, 2.6, ch?.up === false ? "grey" : "normal");
      this.hit(box, { type: "host", id: copilot });
      this.label(copilot, L.chewie.x + 22, L.chewie.y - 4, "#e6e8ec", 11, "left", 800);
    }
    if (id) this.label(id, x, y + 4, "#14141c", 12, "center", 800);
    return { x: x - 70, y: y - 70, w: 180, h: 140 };
  }

  private drawPlanets(time: number): void {
    const { ctx } = this;
    const st = this.state;
    const host = (id: string) => st?.hosts.find((h) => h.id === id);
    // twin suns of tatooine: pixel discs with a stepped halo
    for (const [sx, sy, r, core, halo] of [
      [L.tatooine.x + 118, L.tatooine.y - 92, 14, "#ffe9b0", "rgba(255,214,120,0.18)"],
      [L.tatooine.x + 146, L.tatooine.y - 74, 9, "#ffc078", "rgba(255,170,90,0.16)"],
    ] as const) {
      for (let ring = 3; ring >= 1; ring--) {
        ctx.fillStyle = halo;
        const rr = r * (1 + ring * 0.45);
        this.disc(sx, sy, rr);
      }
      ctx.fillStyle = core;
      this.disc(sx, sy, r);
    }
    // planet 1 looks like naboo and planet 2 like tatooine, whoever lives there
    for (const [place, style, p] of [["planet1", "naboo", L.naboo], ["planet2", "tatooine", L.tatooine]] as const) {
      const id = this.idAt(place);
      const h = host(id ?? "");
      const down = h?.up === false;
      ctx.globalAlpha = id ? 1 : 0.35;
      drawPixels(ctx, planet(down ? "dead" : style, 40), p.x, p.y, (p.r * 2) / 80, { anchor: "center", fit: 0.15 });
      ctx.globalAlpha = 1;
      if (!id) {
        this.label(t("placeFree"), p.x - p.r - 14, p.y - p.r + 6, "rgba(230,232,236,0.45)", 13, "right", 600);
        continue;
      }
      if (h && (h.containers.length || h.containersStale !== null)) this.holoFrame(place === "planet1" ? L.nabooRoster : L.tatooineRoster);
      this.hit({ x: p.x - p.r, y: p.y - p.r, w: p.r * 2, h: p.r * 2 }, { type: "host", id });
      this.label(id, p.x - p.r - 14, p.y - p.r + 6, down ? "#ff8a80" : "#e6e8ec", 15, "right", 800);
      this.badge(h, p.x - p.r - 96 * this.ts + 10, p.y - p.r + 16);
      if (down) this.downLabel(id, p.x, p.y + p.r + 22, "center");
    }
    void time;
  }

  /** A faint projected panel with bright corners, so names read against the stars. */
  private holoFrame(box: Box): void {
    const { ctx } = this;
    const x = box.x - 6;
    const y = box.y - 6;
    const w = box.w + 6;
    const h = box.h + 10;
    ctx.fillStyle = "rgba(8,18,38,0.72)";
    this.snapRect(x, y, w, h);
    ctx.fillStyle = "rgba(127,227,255,0.16)";
    this.snapRect(x, y, w, 1);
    this.snapRect(x, y + h, w, 1);
    ctx.fillStyle = "rgba(127,227,255,0.65)";
    for (const [cx, sx] of [[x, 0], [x + w, -1]] as const) {
      for (const [cy, sy] of [[y, 0], [y + h, -1]] as const) {
        this.snapRect(cx + sx * 12, cy + sy * 2, 12, 2);
        this.snapRect(cx + sx * 2, cy + sy * 12, 2, 12);
      }
    }
  }

  /** A filled circle made of whole 2-unit cells. */
  private disc(cx: number, cy: number, r: number): void {
    for (let dy = -r; dy <= r; dy += CELL) {
      const half = Math.floor(Math.sqrt(Math.max(0, r * r - dy * dy)) / CELL) * CELL;
      this.snapRect(cx - half, cy + dy, half * 2, CELL);
    }
  }

  private drawLanes(time: number, naboo: HostState | undefined, tatooine: HostState | undefined): void {
    const { ctx } = this;
    const from = { x: L.holotable.x, y: L.holotable.y - 68 };
    const lane = (to: { x: number; y: number }, up: boolean | null | undefined, bend: number) => {
      ctx.strokeStyle = up === false ? "rgba(239,59,48,0.6)" : "rgba(127,227,255,0.35)";
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 12]);
      ctx.lineDashOffset = -time * 40;
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      ctx.quadraticCurveTo((from.x + to.x) / 2, (from.y + to.y) / 2 + bend, to.x, to.y);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    lane(L.naboo, naboo?.up, -140);
    lane(L.tatooine, tatooine?.up, 120);
  }

  private drawGate(time: number): void {
    const { ctx } = this;
    const { x, y, r } = L.gate;
    const routes = this.state?.routes ?? [];
    const blocked = routes.filter((rt) => rt.blocked).length;
    // lanes from the gate to each host that publishes routes
    const byHost = new Map<string, Route[]>();
    for (const rt of routes) byHost.set(rt.host, [...(byHost.get(rt.host) ?? []), rt]);
    for (const [hid, list] of byHost) {
      const to = this.anchors.places[hid === "edge" ? "edge" : (this.placeOf(hid) ?? "pod")];
      if (!to) continue;
      const bad = list.some((rt) => rt.ok === false);
      const blk = list.some((rt) => rt.blocked);
      ctx.strokeStyle = bad ? "rgba(239,59,48,0.55)" : blk ? "rgba(255,176,46,0.35)" : "rgba(176,108,255,0.30)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 7]);
      ctx.lineDashOffset = time * 30;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(to.x, to.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    const frame = this.reduced ? 0 : Math.floor(time * 4);
    drawPixels(ctx, gateArt(frame, blocked > 0), x, y, CELL, { anchor: "center", fit: 0.15 });
    this.hit({ x: x - r - 4, y: y - r - 4, w: (r + 4) * 2, h: (r + 4) * 2 }, { type: "gate" });
    // beacons, one per route
    routes.forEach((rt, i) => {
      const a = -Math.PI / 2 + (i / Math.max(1, routes.length)) * Math.PI * 2;
      const bx = x + Math.cos(a) * (r + 24);
      const by = y + Math.sin(a) * (r + 24);
      const color = rt.ok ? "#5cff8a" : rt.blocked ? "#ffb02e" : rt.ok === false ? "#ef3b30" : "#6b7482";
      const on = rt.ok !== false || this.blink(time, 3, i);
      ctx.globalAlpha = on ? 1 : 0.35;
      drawPixels(ctx, lampArt(color), bx, by, CELL, { anchor: "center" });
      ctx.globalAlpha = 1;
      this.hit({ x: bx - 8, y: by - 8, w: 16, h: 16 }, { type: "route", route: rt });
    });
    const words = t("gate").split(" ");
    const half = Math.ceil(words.length / 2);
    [words.slice(0, half), words.slice(half)].forEach((w, i) => this.label(w.join(" "), x, y + r + 44 + i * 12 * this.ts, "rgba(200,170,255,0.85)", 9.5, "center", 800));
    if (blocked) {
      const on = this.blink(time, 2);
      ctx.fillStyle = on ? "rgba(239,59,48,0.9)" : "rgba(239,59,48,0.45)";
      for (let i = -2; i <= 2; i++) this.snapRect(x + i * 10 - 1.5, y - r - 10, 3, r * 2 + 20);
      this.label(`${t("blockade")} · ${blocked}`, x, y + r + 74, on ? "#ff8a80" : "rgba(255,138,128,0.6)", 11, "center", 800);
    }
  }

  /** Draws text cut with an ellipsis to fit `maxW` (cut strings are cached). */
  private fitText(text: string, x: number, y: number, maxW: number, color: string, size: number, weight: 600 | 800 = 600): void {
    const { ctx } = this;
    const font = `${weight} ${size * this.ts}px ${FONT}`;
    const key = `${font}|${Math.round(maxW)}|${text}`;
    let out = this.fitCache.get(key);
    if (out === undefined) {
      ctx.font = font;
      out = text;
      if (ctx.measureText(out).width > maxW) {
        let lo = 0;
        let hi = text.length;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxW) lo = mid;
          else hi = mid - 1;
        }
        out = `${text.slice(0, lo)}…`;
      }
      if (this.fitCache.size > 3000) this.fitCache.clear();
      this.fitCache.set(key, out);
    }
    this.label(out, x, y, color, size, "left", weight);
  }

  /**
   * What runs on a machine. Whatever needs a look gets a card of its own with
   * the reason; the healthy rest stand in formation by faction, small but
   * always with their names.
   */
  private drawRoster(h: HostState | undefined, box: Box, time: number): void {
    if (!h) return;
    const units = h.containers;
    const { ctx } = this;
    const k = this.ts;
    const stale = h.up === false ? null : staleText(h);
    if (stale) {
      this.fitText(stale, box.x, box.y + 9 * k, box.w, "#ffb02e", 9);
      box = { ...box, y: box.y + 16 * k, h: box.h - 16 * k };
    }
    if (!units.length) return;
    const look = units.filter(needsLook).sort((a, b) => lookRank(a) - lookRank(b));
    const calm = units.filter((c) => !needsLook(c));
    const groups = FACTION_ORDER.map((f) => ({ f, list: calm.filter((c) => c.faction === f) })).filter((g) => g.list.length);
    const inline = box.w >= 360 * k; // faction names beside their units, or above them
    const labelW = inline ? 98 * k : 0;
    const cols = Math.max(1, Math.floor(box.w / (205 * k)));
    const colW = box.w / cols;

    type Spot = { c: Container; x: number; y: number; w: number };
    type Plan = { cardH: number; rowH: number; font: number; spots: Spot[]; heads: { f: Faction; n: number; x: number; y: number }[]; bottom: number };
    const plan = (cardH: number, rowH: number, font: number): Plan => {
      const spots: Spot[] = [];
      const heads: Plan["heads"] = [];
      let y = box.y + Math.ceil(look.length / cols) * (cardH + 4 * k) + (look.length ? 4 * k : 0);
      for (const g of groups) {
        heads.push({ f: g.f, n: g.list.length, x: box.x, y: inline ? y + rowH / 2 + 4 * k : y + 11 * k });
        if (!inline) y += 14 * k;
        let x = box.x + labelW;
        for (const c of g.list) {
          const full = 25 * k + this.textWidth(c.busy ? `${c.name} ⚙` : c.name, font, 600) + 9 * k;
          const w = Math.min(full, box.w - labelW);
          if (x + w > box.x + box.w + 9 * k && x > box.x + labelW) {
            x = box.x + labelW;
            y += rowH;
          }
          spots.push({ c, x, y, w });
          x += w;
        }
        y += rowH + (inline ? 2 : 3) * k;
      }
      return { cardH, rowH, font, spots, heads, bottom: y };
    };
    let p: Plan | null = null;
    for (const [cardH, rowH, font] of [[34, 27, 11.5], [32, 24, 11], [28, 21, 10.5], [24, 18, 9.5], [21, 16, 9]]) {
      p = plan(cardH * k, rowH * k, font);
      if (p.bottom <= box.y + box.h + 2) break;
    }
    const { cardH, rowH, font, spots, heads } = p!;
    const limit = box.y + box.h + 6;

    const down = h.up === false || stale !== null;
    if (down) ctx.globalAlpha = 0.45;
    look.forEach((c, i) => {
      const y = box.y + Math.floor(i / cols) * (cardH + 4 * k);
      if (y + cardH <= limit) this.drawLookCard(c, { x: box.x + (i % cols) * colW, y, w: colW - 6 * k, h: cardH }, time, i, down);
    });
    let hidden = 0;
    for (const g of heads) if (g.y <= limit) this.label(inline ? `${tFactionShort(g.f)} ${g.n}` : `${tFactionShort(g.f)} · ${g.n}`, g.x, g.y, factionColor(g.f), 9, "left", 800);
    spots.forEach((s, i) => {
      if (s.y + rowH > limit) hidden++;
      else this.drawCalmUnit(s.c, s.x, s.y, s.w, rowH, font, time, i);
    });
    if (hidden) {
      this.label(`+${hidden} ${t("more")}`, box.x + box.w - 8, box.y + box.h, HOLO, 11, "right", 800);
      this.hit({ x: box.x + box.w - 80 * k, y: box.y + box.h - 14 * k, w: 80 * k, h: 18 * k }, { type: "host", id: h.id });
    }
    ctx.globalAlpha = 1;
  }

  /** The sprite of a container now: idle frames now and then, a hop while busy, probes and BB-8 hover. */
  private unitFrame(c: Container, time: number, i: number, px: number): { name: SpriteName; lift: number } {
    let name = FACTION_SPRITE[c.faction];
    if (this.reduced || c.status !== "running") return { name, lift: 0 };
    const step = Math.floor(time * 2 + i * 1.37);
    const alt = IDLE_FRAME[c.faction];
    if (alt && (c.faction === "probe" ? step % 2 === 1 : step % 5 === 0)) name = alt;
    const hop = c.busy ? Math.floor(time * 4 + i) % 2 : (c.faction === "probe" || c.faction === "bb8") && Math.floor(time * 1.5 + i) % 2;
    return { name, lift: hop ? px : 0 };
  }

  private drawCalmUnit(c: Container, x: number, y: number, w: number, rowH: number, font: number, time: number, i: number): void {
    const k = this.ts;
    const px = this.cellFor(FACTION_SPRITE[c.faction], rowH - 2 * k);
    const { name, lift } = this.unitFrame(c, time, i, px);
    drawSprite(this.ctx, name, x + 11 * k, y + rowH - 1 * k - lift, px, "normal", false, 0);
    const unfixable = (c.vulns?.critical ?? 0) > 0; // critical, and nobody has patched it yet
    this.fitText(c.busy ? `${c.name} ⚙` : c.name, x + 23 * k, y + rowH / 2 + 4 * k, w - 25 * k, c.busy ? HOLO : "#cfd8e6", font);
    if (unfixable) {
      this.ctx.fillStyle = "#ff8a80";
      this.snapRect(x + 17 * k, y + 2 * k, 4 * k, 4 * k);
    }
    this.hit({ x, y, w: w - 4 * k, h: rowH }, { type: "container", container: c });
  }

  /** A container with something to do: what it is and why, with a Sith fighter on it for the criticals that can be dealt with. */
  private drawLookCard(c: Container, b: Box, time: number, i: number, down: boolean): void {
    const { ctx } = this;
    const k = this.ts;
    const running = c.status === "running";
    const crit = fixUrgent(c);
    const waits = fixWaiting(c); // amber: there is no image to install yet
    const tone = !running || waits ? "255,176,46" : crit ? "239,59,48" : "127,227,255";
    ctx.fillStyle = `rgba(${tone},0.1)`;
    this.snapRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = `rgba(${tone},0.85)`;
    this.snapRect(b.x, b.y, 2.5 * k, b.h);
    const px = this.cellFor(FACTION_SPRITE[c.faction], b.h - 6 * k);
    const { name, lift } = this.unitFrame(c, time, i, 0);
    const sx = b.x + 17 * k;
    const sy = b.y + b.h - 3 * k - lift;
    if (crit && running && this.blink(time, 1.5, i * 0.5)) drawSprite(ctx, name, sx, sy, px, "crit", false, 0);
    drawSprite(ctx, name, sx, sy, px, running ? "normal" : "grey", false, 0);
    let right = b.x + b.w - 6 * k;
    if (crit) {
      const fx = this.cellFor("sithFighter", Math.min(17 * k, b.h - 8 * k));
      const bob = this.reduced ? 0 : Math.round(Math.sin(time * 2 + i * 1.7) * 2);
      const f = drawSprite(ctx, "sithFighter", right - 5.5 * fx, b.y + b.h / 2 + 3.5 * fx + bob, fx, "normal", true);
      if (down) ctx.globalAlpha = 0.45;
      right = f.x - 4 * k;
    }
    const why = [
      !running ? t(statusKey(c.status)) : "",
      fixShort(c),
      c.update ? `▲ ${c.update.tag === "digest" ? t("digest") : c.update.tag}` : "",
    ].filter(Boolean).join(" · ");
    const color = !running || waits ? "#ffb02e" : crit ? "#ff8a80" : HOLO;
    const tx = b.x + 32 * k;
    if (b.h >= 27 * k) {
      this.fitText(c.name, tx, b.y + b.h / 2 - 2 * k, right - tx, "#ffffff", 12, 800);
      this.fitText(why, tx, b.y + b.h / 2 + 11 * k, right - tx, color, 9.5);
    } else {
      const w = Math.min(this.textWidth(c.name, 10.5, 800), (right - tx) * 0.62);
      this.fitText(c.name, tx, b.y + b.h / 2 + 4 * k, w + 1, "#ffffff", 10.5, 800);
      this.fitText(why, tx + w + 7 * k, b.y + b.h / 2 + 4 * k, right - tx - w - 7 * k, color, 9);
    }
    this.hit(b, { type: "container", container: c });
  }

  /** Where a machine's pilots sit: its place, or next to the pod (laptops, machines with no place). */
  private pilotBox(host: string): Box {
    const boxes: Partial<Record<Place, Box>> = {
      bridge: L.pilots,
      planet1: L.nabooPilots,
      planet2: L.tatooinePilots,
      hangar: L.hangarPilots,
      copilot: L.hangarPilots,
    };
    const place = this.placeOf(host);
    return (place && boxes[place]) || L.groguPilots;
  }

  private drawAllPilots(sessions: Session[], time: number): void {
    // the ones that need you first, then the busy ones
    const sorted = [...sessions].sort((a, b) => SESSION_ORDER[a.state] - SESSION_ORDER[b.state] || (b.stateSince ?? 0) - (a.stateSince ?? 0));
    const byBox = new Map<Box, Session[]>();
    for (const s of sorted) {
      const box = this.pilotBox(s.host);
      byBox.set(box, [...(byBox.get(box) ?? []), s]);
    }
    this.walking = false;
    const now = performance.now();
    const dt = Math.min(0.25, Math.max(0, (now - this.walkClock) / 1000));
    this.walkClock = now;
    const seen = new Set<string>();
    let i = 0;
    for (const [box, list] of byBox) {
      this.drawOffice(list, box, time, dt, i, seen);
      i += list.length;
    }
    for (const id of this.walkers.keys()) if (!seen.has(id)) this.walkers.delete(id);
  }

  /** Where each pilot stands now; they walk towards the spot their state gives them. */
  private walkers = new Map<string, { x: number; y: number; box: Box }>();
  private walkClock = performance.now();
  /** Someone walked in the last frame: keep the frame rate up. */
  private walking = false;

  /**
   * A small office per room. Pilots that work (or wait for you) sit at a
   * console; free ones stand below, each with its title; after a while free
   * they sit down and doze. They walk when their state gives them a new spot.
   */
  private drawOffice(sessions: Session[], box: Box, time: number, dt: number, first: number, seen: Set<string>): void {
    const now = Date.now();
    const seated = (s: Session) => s.state === "offline" || (s.state === "idle" && now - (s.stateSince ?? now) > BENCH_AFTER_MS);
    const workers = sessions.filter((s) => s.state === "busy" || s.state === "waiting");
    const rest = sessions.filter((s) => s.state !== "busy" && s.state !== "waiting");
    // most recently used first: that is the one you are likely to go back to
    const free = [...rest.filter((s) => s.state === "idle" && !seated(s)), ...rest.filter(seated), ...rest.filter((s) => s.state === "ended")];
    const all = [...workers, ...free];
    const { z, cols, shown, seats: spots } = seats(box, workers.length, free.length, this.ts);
    const colW = Math.min(box.w / cols, 430 * this.ts);

    if (!all.length) return;
    if (workers.length && shown > workers.length) {
      const s = spots[workers.length];
      this.label(`${t("freePilots")} · ${free.length}`, s.x + 2, s.y - 4 * z, "rgba(151,162,182,0.9)", 9, "left", 800);
    }
    all.slice(0, shown).forEach((s, i) => {
      const at = spots[i];
      const desk = i < workers.length;
      const target = { x: at.x + 13.5 * z, y: at.y + at.h - (desk ? 5 : 2) * z };
      const p = this.walk(s.id, box, target, dt);
      seen.add(s.id);
      if (desk) this.drawPilot(s, at.x, at.y, colW - 8, at.h, time, first + i, p.arrived);
      else this.drawFree(s, at.x, at.y, colW - 8, at.h, time, first + i, p.arrived, seated(s));
      if (!p.arrived) this.drawWalker(s, p.x, p.y, time, first + i, p.flip);
    });
    const at = spots[shown];
    if (at) {
      this.label(`+${all.length - shown} ${t("more")}`, at.x + 6, at.y + at.h / 2 + 4, HOLO, 11, "left", 800);
    }
  }

  /** Moves a pilot towards its spot; reduced motion jumps there. */
  private walk(id: string, box: Box, to: { x: number; y: number }, dt: number): { x: number; y: number; arrived: boolean; flip: boolean } {
    let w = this.walkers.get(id);
    if (!w || w.box !== box || this.reduced) {
      w = { x: to.x, y: to.y, box };
      this.walkers.set(id, w);
    }
    const dx = to.x - w.x;
    const dy = to.y - w.y;
    const dist = Math.hypot(dx, dy);
    const step = WALK_SPEED * this.ts * dt;
    if (dist <= step || dist < 0.5) {
      w.x = to.x;
      w.y = to.y;
      return { x: w.x, y: w.y, arrived: true, flip: false };
    }
    w.x += (dx / dist) * step;
    w.y += (dy / dist) * step;
    this.walking = true;
    return { x: w.x, y: w.y, arrived: false, flip: dx < 0 };
  }

  private drawWalker(s: Session, x: number, y: number, time: number, i: number, flip: boolean): void {
    const ghost = s.state === "offline" || s.state === "ended";
    const stride = Math.floor(time * 6 + i) % 2 === 0;
    const box = drawSprite(this.ctx, stride ? "pilotWalk" : "pilotStand", x, y, this.cellFor("pilotStand", 30 * this.ts), ghost ? "ghost" : "normal", flip);
    this.hit(box, { type: "session", session: s });
  }

  /** A free pilot: standing, or dozing on a stool after a while, with its title beside it. */
  private drawFree(s: Session, x: number, y: number, w: number, h: number, time: number, i: number, arrived: boolean, seated: boolean): void {
    const { ctx } = this;
    const ghost = s.state === "offline" || s.state === "ended";
    const z = h / 31;
    const floor = y + h - 2 * z;
    if (arrived) {
      // small rows show the pilot from the waist up, twice the size
      const whole = this.cellFor("pilotStand", h - 3 * z) * this.scale * this.dpr >= 2;
      const name: SpriteName = !whole ? "rebelA" : seated ? "pilotSit" : "pilotStand";
      if (seated && whole) {
        ctx.fillStyle = "#3a3c4a";
        this.snapRect(x + 4 * z, floor - 3 * z, 19 * z, 3 * z);
      }
      const px = this.cellFor(whole ? "pilotStand" : "rebelA", h - (whole ? 3 : 9) * z);
      const b = drawSprite(ctx, name, x + 13.5 * z, floor - (seated && whole ? 3 * z : 0), px, ghost ? "ghost" : "normal");
      if (seated && !ghost) this.label("z", b.x + b.w - 1, b.y + 3 * z - (this.reduced ? 0 : Math.floor(time * 2 + i) % 4) * z, "rgba(169,178,191,0.8)", 8);
    }
    const tagX = this.drawRcTag(s, x + w, y + 5 * z);
    const tx = x + 32 * z;
    const maxW = tagX - tx - 6;
    const dim = seated || ghost;
    const two = h >= 26 * this.ts && !this.tooSmall(9);
    this.fitText(s.name, tx, y + (two ? 13 * z : h / 2 + 4 * z), maxW, ghost ? "rgba(127,227,255,0.6)" : dim ? "#97a2b6" : "#dbe3ef", 11);
    if (two) this.fitText(this.pilotNote(s), tx, y + 25 * z, maxW, "rgba(169,178,191,0.75)", 9);
    this.hit({ x, y, w, h }, { type: "session", session: s });
  }

  /** "my-app · free 16 min": where, what state, how long. */
  private pilotNote(s: Session): string {
    // in a place of its own the machine is obvious; next to the pod or in the hangar it is not
    const own = ["bridge", "planet1", "planet2"].includes(this.placeOf(s.host) ?? "");
    return `${own ? s.project : `${s.host} · ${s.project}`} · ${tSessionState(s.state)}${s.stateSince ? ` ${ago(s.stateSince)}` : ""}`;
  }

  /** The Remote Control tag, right-aligned at `right`; returns its left edge. */
  private drawRcTag(s: Session, right: number, y: number): number {
    const { ctx } = this;
    const k = this.ts;
    const w = 22 * k;
    const x = right - w;
    const color = s.rc === true ? HOLO : s.rc === false ? "#ef3b30" : "#6b7482";
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    if (s.rc === null) ctx.setLineDash([2, 2]);
    ctx.strokeRect(x, y, w, 13 * k);
    ctx.setLineDash([]);
    if (s.rc === true) {
      ctx.fillStyle = "rgba(127,227,255,0.18)";
      ctx.fillRect(x, y, w, 13 * k);
    }
    this.label("RC", x + w / 2, y + 10 * k, color, 9, "center", 800);
    if (s.rc === false) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(x + 2, y + 11 * k);
      ctx.lineTo(x + w - 2, y + 2 * k);
      ctx.stroke();
    }
    return x;
  }

  private drawPilot(s: Session, x: number, y: number, w: number, h: number, time: number, i: number, seated: boolean): void {
    const { ctx } = this;
    const busy = s.state === "busy";
    const waiting = s.state === "waiting";
    const ghost = s.state === "offline" || s.state === "ended";
    const typing = busy && !this.reduced && Math.floor(time * 4 + i) % 2 === 1;
    const k = this.ts;
    const px = (h >= 38 * k ? 2.6 : 2) * k;
    const desk = y + h - 6 * k;
    // the console: a desk the pilot's hands rest on, with a screen strip on its front
    ctx.fillStyle = "#22283a";
    this.snapRect(x, desk - 1 * k, 27 * k, 6 * k);
    ctx.fillStyle = busy ? (typing ? "#bff3ff" : HOLO) : waiting ? "#ffe27a" : "rgba(127,227,255,0.22)";
    this.snapRect(x + 3 * k, desk + 1.5 * k, 21 * k, 2 * k);
    const sprite = seated ? drawSprite(ctx, typing ? "rebelB" : "rebelA", x + 13.5 * k, desk + 1 * k, px, ghost ? "ghost" : "normal") : { x: x + 2 * k, y: desk - 24 * k, w: 23 * k, h: 24 * k };
    if (waiting && seated) {
      const by = sprite.y - 3 * k - (this.blink(time, 2) ? 0 : 2);
      ctx.fillStyle = "#ffe27a";
      this.snapRect(x + 20 * k, by - 9 * k, 11 * k, 11 * k);
      this.label("!", x + 25.5 * k, by, "#14141c", 10, "center", 800);
    }
    const tagX = this.drawRcTag(s, x + w, y + 6 * k);
    // state chip before the name: cyan = working, gold = needs you, grey = idle
    const tx = x + 34 * k;
    const chip = waiting ? "#ffe27a" : busy ? HOLO : ghost ? "rgba(127,227,255,0.35)" : "#59627a";
    const twoLines = h >= 30 * k && !this.tooSmall(9);
    const nameY = y + (twoLines ? 15 * k : h / 2 + 4 * k);
    ctx.fillStyle = chip;
    if (!busy || this.blink(time, 2, i)) this.snapRect(tx, nameY - 7 * k, 5 * k, 5 * k);
    const nx = tx + 9 * k;
    const maxW = tagX - nx - 6;
    const nameColor = waiting ? "#ffe27a" : ghost ? "rgba(127,227,255,0.6)" : busy ? "#ffffff" : "#97a2b6";
    this.fitText(s.name, nx, nameY, maxW, nameColor, 11.5, busy || waiting ? 800 : 600);
    if (twoLines) {
      const sub = this.pilotNote(s);
      this.fitText(sub, nx, y + 29 * k, maxW, waiting ? "rgba(255,226,122,0.85)" : "rgba(169,178,191,0.8)", 9, 600);
    }
    this.hit({ x, y, w, h }, { type: "session", session: s });
  }

  private drawThreats(hosts: HostState[]): void {
    const { ctx } = this;
    const time = this.reduced ? 0 : performance.now() / 1000;
    for (const h of hosts) {
      const place = this.placeOf(h.id);
      const lord = place ? this.anchors.lords[place] : undefined;
      if (!lord) continue;
      // Critical alerts: the Sith lord (red blade, red halo). Warnings: an
      // inquisitor (orange blade, no halo), beside the lord when both fire.
      // Info alerts only show in the panel.
      const firing = h.alerts.filter((a) => a.state === "Alerting");
      const critical = firing.filter((a) => a.level === "critical");
      const warning = firing.filter((a) => a.level === "warning");
      const { x, y } = lord;
      if (critical.length) {
        ctx.fillStyle = this.blink(time, 1.5) ? "rgba(239,59,48,0.22)" : "rgba(239,59,48,0.12)";
        this.disc(x, y - 18, 30);
        const box = drawSprite(ctx, "sithLord", x, y, 3);
        if (critical.length > 1) this.label(`×${critical.length}`, box.x + box.w + 2, box.y + 10, "#ff8a80", 10, "left", 800);
        this.hit(box, { type: "alerts", host: h.id, alerts: critical });
      }
      if (warning.length) {
        const wx = critical.length ? x - 38 : x;
        const box = drawSprite(ctx, "sithInquisitor", wx, y, 2.6);
        if (warning.length > 1) this.label(`×${warning.length}`, box.x - 2, box.y + 10, "#ffb02e", 10, "right", 800);
        this.hit(box, { type: "alerts", host: h.id, alerts: warning });
      }
    }
  }

  /** Alerts that belong to no machine: a Sith ship adrift by the gate, red when one is critical. */
  private drawStray(alerts: Alert[], time: number): void {
    const firing = alerts.filter((a) => a.state === "Alerting" && a.level !== "info");
    if (!firing.length) return;
    const { ctx } = this;
    const k = this.ts;
    const { x, y } = L.stray;
    const critical = firing.some((a) => a.level === "critical");
    ctx.fillStyle = critical ? `rgba(239,59,48,${this.blink(time, 1.5) ? 0.22 : 0.12})` : "rgba(255,176,46,0.10)";
    this.disc(x, y - 10, 30);
    const box = drawSprite(ctx, "sithFighter", x, y + (this.reduced ? 0 : Math.sin(time * 1.2) * 3), 5);
    this.label(`${t("stray")} · ${firing.length}`, x, y + 20 * k, critical ? "#ff8a80" : "#ffb02e", 9.5, "center", 800);
    this.hit({ x: box.x - 8, y: y - 40, w: box.w + 16, h: 40 + 26 * k }, { type: "alerts", host: null, alerts: firing });
  }

  /** The home network: a sensor room with a radar; every device on the LAN is a blip. */
  private drawLanRoom(time: number): void {
    const { ctx } = this;
    const st = this.state;
    const lan = st?.lan ?? [];
    const src = st?.sources.lan;
    const box = L.lan;
    // the walls stay neutral: a failed scan is not the network being down
    this.room(box, t("lanRoom"), undefined, "lan", "#3f7f86", src?.ok ? true : null);
    const online = lan.filter((d) => d.online).length;
    if (lan.length) {
      // on phones the radar sits in the top-right corner: the count goes under the title instead
      const portrait = L === PORTRAIT;
      this.label(`${online} ${t("lanOnlineShort")}`, portrait ? box.x + 10 : box.x + box.w - 10, box.y + (portrait ? 34 : 16), "rgba(127,227,255,0.75)", 10, portrait ? "left" : "right", 600);
    }

    const { x, y, r } = L.lanRadar;
    ctx.fillStyle = "#06191d";
    this.disc(x, y, r);
    // rings and cross hairs, made of snapped dots
    ctx.fillStyle = "rgba(92,255,180,0.35)";
    for (const ring of [r, r * 0.66, r * 0.33]) {
      const n = Math.round(ring * 0.9);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        this.snapRect(x + Math.cos(a) * ring - 0.75, y + Math.sin(a) * ring - 0.75, 1.5, 1.5);
      }
    }
    ctx.fillStyle = "rgba(92,255,180,0.18)";
    this.snapRect(x - r, y, r * 2, 1);
    this.snapRect(x, y - r, 1, r * 2);
    // the sweep: 48 steps a turn, a fading trail behind it
    const steps = 48;
    const step = this.reduced ? 6 : Math.floor(time * 12) % steps;
    const sweep = (step / steps) * Math.PI * 2;
    for (let k = 0; k < 6; k++) {
      const a = sweep - k * 0.09;
      ctx.fillStyle = `rgba(92,255,180,${(0.7 - k * 0.11).toFixed(2)})`;
      for (let d = 3; d < r; d += 2.5) this.snapRect(x + Math.cos(a) * d - 1, y + Math.sin(a) * d - 1, 2, 2);
    }
    // blips: where each device sits is fixed (from its MAC); it lights up as the sweep passes
    const fresh = new Set(newLanDevices(lan).map((d) => d.mac));
    for (const d of lan) {
      if (!d.online) continue;
      const h = hashOf(d.mac);
      const a = (h % 3600) / 3600 * Math.PI * 2;
      const dist = (0.25 + ((h >>> 12) % 1000) / 1000 * 0.65) * r;
      const behind = (((sweep - a) % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const lit = this.reduced || behind < 0.9;
      ctx.fillStyle = fresh.has(d.mac) ? "#ffe27a" : lit ? "#b8ffd8" : "rgba(92,255,180,0.45)";
      const size = lit ? 3 : 2;
      this.snapRect(x + Math.cos(a) * dist - size / 2, y + Math.sin(a) * dist - size / 2, size, size);
    }
    // the dish under it
    ctx.fillStyle = "#3f7f86";
    this.snapRect(x - 10, y + r + 2, 20, 3);
    if (!lan.length) this.label(src?.off ? t("lanOff") : src?.ok === false && src.error !== "not yet" ? t("lanScanFailed") : t("lanScanning"), L.lanRoster.x + 4, L.lanRoster.y + 20, "rgba(127,227,255,0.6)", 11, "left", 600);
  }

  /** Every device on the network, with its icon and name, in as few columns as fit. */
  private drawLanRoster(lan: LanDevice[], time: number): void {
    if (!lan.length) return;
    const { ctx } = this;
    const k = this.ts;
    const box = L.lanRoster;
    const fresh = new Set(newLanDevices(lan).map((d) => d.mac));
    // new devices first: they are the news
    const list = sortForMap(lan).sort((a, b) => Number(fresh.has(b.mac)) - Number(fresh.has(a.mac)));
    const configs = [
      { rowH: 30 * k, sub: !this.tooSmall(9), px: 2.1 * k },
      { rowH: 21 * k, sub: false, px: 1.8 * k },
      { rowH: 17 * k, sub: false, px: 1.5 * k },
    ];
    const maxCols = Math.max(1, Math.floor(box.w / (104 * k)));
    let chosen = { cols: maxCols, ...configs[configs.length - 1] };
    search: for (const c of configs) {
      for (let cols = 1; cols <= maxCols; cols++) {
        if (Math.floor(box.h / c.rowH) * cols >= list.length) {
          chosen = { cols, ...c };
          break search;
        }
      }
    }
    const rows = Math.max(1, Math.floor(box.h / chosen.rowH));
    const slots = rows * chosen.cols;
    const shown = list.length > slots ? slots - 1 : list.length;
    const colW = box.w / chosen.cols;
    for (let i = 0; i < shown; i++) {
      const d = list[i];
      const x = box.x + Math.floor(i / rows) * colW;
      const y = box.y + (i % rows) * chosen.rowH;
      const cx = x + 8 * k;
      const cy = y + chosen.rowH / 2;
      drawPixels(ctx, lanIconArt(d.kind, d.online), cx, cy, chosen.px, { anchor: "center" });
      const tx = x + (LAN_ICON * chosen.px) / 2 + 13 * k;
      let right = x + colW - 8;
      if (fresh.has(d.mac)) {
        // a new device blinks a gold mark until it is a day old
        if (this.blink(time, 1.5)) {
          ctx.fillStyle = "#ffe27a";
          this.snapRect(right - 6 * k, cy - 3 * k, 6 * k, 6 * k);
        }
        right -= 10 * k;
      }
      const name = lanRealName(d) ?? tWhatShort(d.what, d.brand);
      const color = d.online ? (lanRealName(d) ? "#e6e8ec" : "rgba(214,222,235,0.8)") : "#6b7482";
      if (chosen.sub) {
        this.fitText(name, tx, y + 13 * k, right - tx, color, 11, lanRealName(d) ? 800 : 600);
        // the last part of the address is enough at home: .102
        const extra = !d.online ? ago(d.lastSeen) : lanRealName(d) ? tWhatShort(d.what, d.brand) : (d.model ?? "");
        this.fitText([`.${d.ip.split(".").pop()}`, extra].filter(Boolean).join(" · "), tx, y + 25 * k, right - tx, "rgba(169,178,191,0.8)", 9, 600);
      } else {
        this.fitText(name, tx, cy + 4 * k, right - tx, color, chosen.rowH > 19 * k ? 10.5 : 9.5, lanRealName(d) ? 800 : 600);
      }
      this.hit({ x, y, w: colW - 6, h: chosen.rowH }, { type: "lan", device: d });
    }
    if (shown < list.length) {
      const i = shown;
      const x = box.x + Math.floor(i / rows) * colW;
      const y = box.y + (i % rows) * chosen.rowH;
      this.label(`+${list.length - shown} ${t("more")}`, x + 6, y + chosen.rowH / 2 + 4 * k, HOLO, 10.5, "left", 800);
      this.hit({ x, y, w: colW - 6, h: chosen.rowH }, { type: "lan", device: list[shown] });
    }
  }

  private drawHighlights(time: number): void {
    const { ctx } = this;
    const same = (a: Pick | null, b: Pick) => a !== null && pickKey(a) === pickKey(b);
    for (const h of this.hits) {
      const sel = same(this.selected, h.pick);
      const hov = same(this.hover, h.pick);
      if (!sel && !hov) continue;
      ctx.strokeStyle = sel ? (this.blink(time, 2) ? "#ffe27a" : "rgba(255,226,122,0.6)") : "rgba(127,227,255,0.9)";
      ctx.lineWidth = sel ? 2.5 : 1.5;
      const pad = 3;
      const x0 = h.x - pad;
      const y0 = h.y - pad;
      const x1 = h.x + h.w + pad;
      const y1 = h.y + h.h + pad;
      const k = Math.min(10, h.w / 3, h.h / 3);
      if (sel) {
        // a faint fill so the selection is visible even at a small scale
        ctx.fillStyle = "rgba(255,226,122,0.08)";
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      }
      ctx.beginPath();
      for (const [cx, cy, sx, sy] of [[x0, y0, 1, 1], [x1, y0, -1, 1], [x0, y1, 1, -1], [x1, y1, -1, -1]] as const) {
        ctx.moveTo(cx + sx * k, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy + sy * k);
      }
      ctx.stroke();
    }
  }
}

/** A small stable hash (FNV-1a) of a string. */
function hashOf(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** i18n key for a container status. */
export function statusKey(status: string): "stRunning" | "stExited" | "stRestarting" | "stPaused" | "stCreated" | "stOffline" | "stUnknown" {
  switch (status) {
    case "running": return "stRunning";
    case "exited": case "dead": return "stExited";
    case "restarting": return "stRestarting";
    case "paused": return "stPaused";
    case "created": return "stCreated";
    case "offline": return "stOffline";
    default: return "stUnknown";
  }
}

export function pickKey(p: Pick): string {
  switch (p.type) {
    case "container": return `c:${p.container.host}/${p.container.name}`;
    case "session": return `s:${p.session.key}`;
    case "host": return `h:${p.id}`;
    case "route": return `r:${p.route.url}`;
    case "alerts": return `a:${p.host ?? ""}`;
    case "gate": return "g";
    case "quotas": return "q";
    case "lan": return `l:${p.device.mac}`;
  }
}

export function factionColor(f: Faction): string {
  return {
    bb8: "#ec7d25",
    protocol: "#d9ab3a",
    astromech: "#6f9cff",
    probe: "#a9b2bf",
    trooper: "#c8d6ea",
    hunter: "#8fb07f",
    jawa: "#b7895a",
  }[f];
}
