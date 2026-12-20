// Canvas renderer for the galaxy map: the home base with its rooms, the distant
// planets, hyperspace lanes, the Outer Rim gate and every unit on them.

import type { Alert, Container, Faction, HoloState, HostState, LanDevice, Place, Route, Session } from "../../shared/types.ts";
import { CELL, FALCON, LAN_ICON, TABLE, eyeArt, falconArt, gateArt, lampArt, lanIconArt, podArt, podGlowArt, tableArt } from "./art.ts";
import { ago, t, tFactionShort, tSessionState, tWhatShort } from "./i18n.ts";
import { lanRealName, newLanDevices, sortForMap } from "./landevices.ts";
import { drawPixels, drawSprite, planet, type SpriteName, type Variant } from "./sprites.ts";

export type Pick =
  | { type: "container"; container: Container }
  | { type: "session"; session: Session }
  | { type: "host"; id: string }
  | { type: "route"; route: Route }
  | { type: "sith"; host: string }
  | { type: "alerts"; host: string; alerts: Alert[] }
  | { type: "gate" }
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
/** Pixel size of the pilots away from their consoles. */
const PILOT_PX = 2.6;
const FONT = 'ui-monospace, "JetBrains Mono", Menlo, monospace';

// Layouts, in world units: a wide one, and a tall one for phones where the
// areas are stacked so names stay readable while scrolling.
const LANDSCAPE = {
  world: { w: 1600, h: 1335 },
  home: { x: 20, y: 92, w: 1000, h: 1040 },
  base: { x: 40, y: 120, w: 645, h: 990 },
  bridge: { x: 60, y: 232, w: 605, h: 858 },
  pilots: { x: 75, y: 258, w: 350, h: 370 },
  bridgeRoster: { x: 75, y: 648, w: 580, h: 432 },
  holotable: { x: 570, y: 365 },
  solo: { x: 480, y: 425 },
  skywalker: { x: 112, y: 214 },
  computer: { x: 705, y: 120, w: 300, h: 580 },
  computerRoster: { x: 715, y: 292, w: 282, h: 400 },
  terminal: { x: 742, y: 150 },
  hangar: { x: 705, y: 720, w: 300, h: 390 },
  falcon: { x: 872, y: 862 },
  chewie: { x: 740, y: 944 },
  grogu: { x: 95, y: 1238 },
  groguPilots: { x: 160, y: 1162, w: 600, h: 112 },
  falconRoster: { x: 715, y: 952, w: 282, h: 56 },
  hangarPilots: { x: 715, y: 1012, w: 282, h: 92 },
  naboo: { x: 1330, y: 195, r: 80 },
  nabooRoster: { x: 1150, y: 300, w: 440, h: 310 },
  nabooPilots: { x: 1430, y: 105, w: 165, h: 180 },
  tatooine: { x: 1330, y: 730, r: 80 },
  tatooineRoster: { x: 1150, y: 835, w: 440, h: 280 },
  tatooinePilots: { x: 1430, y: 640, w: 165, h: 180 },
  gate: { x: 1078, y: 650, r: 24 },
  lan: { x: 785, y: 1142, w: 805, h: 180 },
  lanRadar: { x: 842, y: 1236, r: 46 },
  lanRoster: { x: 902, y: 1166, w: 680, h: 150 },
};

type Layout = typeof LANDSCAPE;

const PORTRAIT: Layout = {
  world: { w: 640, h: 4500 },
  home: { x: 8, y: 20, w: 624, h: 2360 },
  base: { x: 18, y: 40, w: 604, h: 1170 },
  bridge: { x: 32, y: 150, w: 576, h: 1045 },
  pilots: { x: 44, y: 176, w: 360, h: 470 },
  bridgeRoster: { x: 44, y: 660, w: 556, h: 520 },
  holotable: { x: 510, y: 290 },
  solo: { x: 432, y: 372 },
  skywalker: { x: 70, y: 128 },
  computer: { x: 18, y: 1230, w: 604, h: 620 },
  computerRoster: { x: 30, y: 1390, w: 582, h: 450 },
  terminal: { x: 52, y: 1260 },
  hangar: { x: 18, y: 1870, w: 604, h: 500 },
  falcon: { x: 400, y: 2020 },
  chewie: { x: 90, y: 2128 },
  grogu: { x: 70, y: 2478 },
  groguPilots: { x: 135, y: 2400, w: 485, h: 130 },
  falconRoster: { x: 30, y: 2150, w: 582, h: 80 },
  hangarPilots: { x: 30, y: 2240, w: 582, h: 120 },
  naboo: { x: 235, y: 2740, r: 80 },
  nabooRoster: { x: 20, y: 2850, w: 600, h: 440 },
  nabooPilots: { x: 335, y: 2660, w: 290, h: 170 },
  tatooine: { x: 235, y: 3410, r: 80 },
  tatooineRoster: { x: 20, y: 3520, w: 600, h: 500 },
  tatooinePilots: { x: 335, y: 3330, w: 290, h: 170 },
  gate: { x: 320, y: 2600, r: 24 },
  lan: { x: 18, y: 4070, w: 604, h: 410 },
  lanRadar: { x: 540, y: 4140, r: 40 },
  lanRoster: { x: 30, y: 4186, w: 582, h: 286 },
};

let L: Layout = LANDSCAPE;

type Anchor = { cx: number; cy: number; rx: number; ry: number; lord: { x: number; y: number } };

/** Where Sith fighters orbit and Sith lords stand, per place. */
function threatAnchors(): Partial<Record<Place, Anchor>> {
  const around = (b: { x: number; y: number; w: number; h: number }, pad: number, lord: { x: number; y: number }): Anchor =>
    ({ cx: b.x + b.w / 2, cy: b.y + b.h / 2, rx: b.w / 2 + pad, ry: b.h / 2 + pad, lord });
  const planetAt = (p: { x: number; y: number; r: number }): Anchor => ({ cx: p.x, cy: p.y, rx: p.r + 45, ry: 52, lord: { x: p.x - 68, y: p.y + 97 } });
  return {
    bridge: around(L.bridge, 18, { x: L.bridge.x + L.bridge.w - 25, y: L.bridge.y + 68 }),
    computer: around(L.computer, 15, { x: L.computer.x + L.computer.w - 30, y: L.computer.y + 120 }),
    planet1: planetAt(L.naboo),
    planet2: planetAt(L.tatooine),
    base: around(L.base, 16, { x: L.skywalker.x + 63, y: L.skywalker.y }),
    hangar: around(L.hangar, 15, { x: L.hangar.x + L.hangar.w - 30, y: L.hangar.y + 70 }),
  };
}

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
  private insetBottom = 0;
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
  private gradients = new Map<string, CanvasGradient>();
  private anchors: { threats: Partial<Record<Place, Anchor>>; places: Partial<Record<Place | "edge", { x: number; y: number }>> } = { threats: {}, places: {} };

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
    this.poke();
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
    const targetY = portrait ? this.base.y + (rect.height - this.insetBottom - this.base.y) / 2 : (rect.height - 30) / 2;
    let x = targetX - this.base.x - cx * s;
    let y = targetY - this.base.y - cy * s;
    if (portrait) {
      x = this.pan.x;
      // already in view: leave the map where it is
      const top = this.base.y + this.pan.y + hit.y * s;
      const bottom = top + hit.h * s;
      if (top >= this.base.y && bottom <= rect.height - this.insetBottom - 8) return;
      ({ x, y } = this.clamped({ x, y }, zoom));
    }
    this.animateTo({ x, y, zoom });
  }

  zoomBy(factor: number): void {
    const rect = this.canvas.getBoundingClientRect();
    const cx = rect.left + (rect.width - this.insetRight) / 2;
    const cy = rect.top + (L === PORTRAIT ? this.base.y + (rect.height - this.insetBottom - this.base.y) / 2 : rect.height / 2);
    this.zoomAt(cx, cy, this.zoom * factor);
    this.poke();
  }

  /** Reserve space on the right for the side panel when fitting the world. */
  setInsetRight(px: number): void {
    this.insetRight = px;
    this.resize();
  }

  /** On phones, the bottom sheet covers this much of the map. */
  setInsetBottom(px: number): void {
    this.insetBottom = px;
    this.clampPan();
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
    this.anchors = { threats: threatAnchors(), places: placeAnchor() };
    this.fitCache.clear();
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
    // the end of the map can be scrolled above the bottom sheet
    const minY = Math.min(0, rect.height - this.insetBottom - 40 - this.base.y - h);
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
    const idle = ts - this.lastInput > 8000 && !this.anim && !this.walking;
    const fps = this.reduced && idle ? 4 : idle ? 12 : 30;
    if (ts - this.lastFrame < 1000 / fps - 2) return;
    this.lastFrame = ts;
    this.stepAnim(ts);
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
    const host = (id: string) => st?.hosts.find((h) => h.id === id);

    this.drawLanes(time, this.hostAt("planet1"), this.hostAt("planet2"));
    this.drawGate(time);
    this.drawHome(time);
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
      this.drawThreats(st.hosts, time);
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

  private gradient(key: string, make: () => CanvasGradient): CanvasGradient {
    let g = this.gradients.get(key);
    if (!g) {
      g = make();
      this.gradients.set(key, g);
    }
    return g;
  }

  private drawNebulae(): void {
    const { ctx } = this;
    const blobs: [number, number, number, string][] = [
      [1350, 380, 420, "rgba(90,40,160,0.16)"],
      [1150, 860, 300, "rgba(30,90,160,0.14)"],
      [500, 500, 600, "rgba(20,60,120,0.10)"],
    ];
    if (L === PORTRAIT) return; // the stacked layout is busy enough
    for (const [x, y, r, c] of blobs) {
      ctx.fillStyle = this.gradient(`neb:${x}`, () => {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, c);
        g.addColorStop(1, "rgba(0,0,0,0)");
        return g;
      });
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }

  private room(box: Box, title: string, h: HostState | undefined, floor: string, wall: string, lights?: boolean | null): void {
    const { ctx } = this;
    const up = lights !== undefined ? lights : (h?.up ?? null);
    ctx.fillStyle = floor;
    this.snapRect(box.x, box.y, box.w, box.h);
    // floor tiles: a dot every 20 units, crisp at any scale
    ctx.fillStyle = "rgba(127,227,255,0.07)";
    for (let x = box.x + 20; x < box.x + box.w; x += 20) {
      for (let y = box.y + 20; y < box.y + box.h; y += 20) this.snapRect(x, y, 1.5, 1.5);
    }
    ctx.fillStyle = up === false ? "#ef3b30" : wall;
    const t = 4;
    this.snapRect(box.x - t / 2, box.y - t / 2, box.w + t, t);
    this.snapRect(box.x - t / 2, box.y + box.h - t / 2, box.w + t, t);
    this.snapRect(box.x - t / 2, box.y - t / 2, t, box.h + t);
    this.snapRect(box.x + box.w - t / 2, box.y - t / 2, t, box.h + t);
    // wall lights
    ctx.fillStyle = up === false ? "#ef3b30" : up === null ? "#6b7482" : "#5cff8a";
    for (let x = box.x + 14; x < box.x + box.w - 10; x += 60) this.snapRect(x, box.y - 1, 6, 2);
    this.label(title, box.x + 10, box.y + 16, up === false ? "#ff8a80" : HOLO, 11, "left", 800);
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
    const host = (id: string) => st?.hosts.find((h) => h.id === id);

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
    this.room(L.base, this.placeTitle(t("baseSkywalker"), "base"), sky, "#0b1020", "#4a5468", baseId ? undefined : null);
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
    this.room(L.bridge, this.placeTitle(t("bridge"), "bridge"), solo, "#0d1428", "#5d7aa8", bridgeId ? undefined : null);
    hitIf({ x: L.bridge.x, y: L.bridge.y, w: L.bridge.w, h: 24 }, bridgeId);
    this.drawHolotable(time);
    const soloBox = drawSprite(ctx, "solo", L.solo.x, L.solo.y, 4, !bridgeId ? "ghost" : solo?.up === false ? "grey" : "normal");
    hitIf(soloBox, bridgeId);
    if (bridgeId) {
      this.label(bridgeId, L.solo.x, L.solo.y + 16, "#e6e8ec", 13, "center", 800);
      this.badge(solo, L.solo.x - 32, L.solo.y + 24);
    }

    // Computer room: a machine of its own (not inside the base).
    const compId = this.idAt("computer");
    const sn = this.hostAt("computer");
    this.room(L.computer, this.placeTitle(t("computerRoom"), "computer"), sn, "#120d18", "#7a4a6a", compId ? undefined : null);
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
    this.room(L.hangar, this.placeTitle(t("hangar"), "hangar"), fa, "#0d1210", "#56705a", hangarId ? undefined : null);
    hitIf({ x: L.hangar.x, y: L.hangar.y, w: L.hangar.w, h: 24 }, hangarId);
    const ship = this.drawFalcon(time, fa, hangarId);
    hitIf(ship, hangarId);
    if (hangarId) this.badge(fa, L.hangar.x + 12, L.hangar.y + 40, true);
    const podId = this.idAt("pod");
    this.drawGrogu(time, podId, (st?.sessions ?? []).some((s) => this.pilotBox(s.host) === L.groguPilots && s.state !== "ended" && s.state !== "offline"));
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
    this.label(id ?? t("placeFree"), x, py + 22 * k, active ? "#e6e8ec" : "rgba(230,232,236,0.5)", 11, "center", 800);
  }

  /** Small gauges: CPU, RAM, disk (or GPU for falcon), and the tunnel if there is one. */
  private badge(h: HostState | undefined, x: number, y: number, gpu = false): void {
    const { ctx } = this;
    const rows: [string, number | null][] = [
      [t("cpu"), h?.cpu ?? null],
      [t("ram"), h?.mem ?? null],
      gpu ? [t("gpu"), h?.gpu?.load ?? null] : [t("disk"), h?.disk ?? null],
    ];
    const k = this.ts;
    const dim = h?.up === false;
    rows.forEach(([name, v], i) => {
      const yy = y + i * 10 * k;
      this.label(name.slice(0, 3).toUpperCase(), x, yy + 7 * k, "rgba(230,232,236,0.7)", 9, "left", 600);
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      this.snapRect(x + 26 * k, yy + 1 * k, 50 * k, 6 * k);
      if (v !== null) {
        ctx.fillStyle = dim ? "#6b7482" : v > 0.9 ? "#ef3b30" : v > 0.75 ? "#ffb02e" : "#5cff8a";
        this.snapRect(x + 26 * k, yy + 1 * k, Math.max(1, 50 * k * Math.min(1, v)), 6 * k);
      }
    });
    if (h?.tunnelConnections !== null && h?.tunnelConnections !== undefined) {
      const n = h.tunnelConnections;
      this.label(`☍ ${t("tunnel")} ×${n}`, x, y + 38 * k, n ? "rgba(127,227,255,0.75)" : "#ff5a4f", 9, "left", n ? 600 : 800);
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
      this.hit({ x: p.x - p.r, y: p.y - p.r, w: p.r * 2, h: p.r * 2 }, { type: "host", id });
      this.label(id, p.x - p.r - 14, p.y - p.r + 6, down ? "#ff8a80" : "#e6e8ec", 15, "right", 800);
      this.badge(h, p.x - p.r - 96 * this.ts + 10, p.y - p.r + 16);
      if (down) this.downLabel(id, p.x, p.y + p.r + 22, "center");
    }
    void time;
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
    this.label(t("gate"), x, y + r + 46, "rgba(200,170,255,0.85)", 10, "center", 800);
    if (blocked) {
      const on = this.blink(time, 2);
      ctx.fillStyle = on ? "rgba(239,59,48,0.9)" : "rgba(239,59,48,0.45)";
      for (let i = -2; i <= 2; i++) this.snapRect(x + i * 10 - 1.5, y - r - 10, 3, r * 2 + 20);
      this.label(`${t("blockade")} · ${blocked}`, x, y + r + 62, on ? "#ff8a80" : "rgba(255,138,128,0.6)", 11, "center", 800);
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

  /** Units listed with their names, grouped by faction, in as few columns as fit. */
  private drawRoster(h: HostState | undefined, box: Box, time: number): void {
    const units = h?.containers ?? [];
    const groups = FACTION_ORDER.map((f) => ({ f, list: units.filter((c) => c.faction === f) })).filter((g) => g.list.length);
    if (!groups.length) return;
    const { ctx } = this;
    const k = this.ts;
    const HEADER = 18 * k;
    const configs = [
      { rowH: 34 * k, sub: !this.tooSmall(9), px: 2.2 * k },
      { rowH: 26 * k, sub: false, px: 1.9 * k },
      { rowH: 21 * k, sub: false, px: 1.5 * k },
    ];
    const maxCols = Math.max(1, Math.floor(box.w / (120 * k)));
    let chosen = { cols: maxCols, ...configs[configs.length - 1] };
    search: for (let cols = 1; cols <= maxCols; cols++) {
      for (const c of configs) {
        if (rosterColumns(groups.map((g) => g.list.length), c.rowH, HEADER, box.h) <= cols) {
          chosen = { cols, ...c };
          break search;
        }
      }
    }
    const colW = box.w / chosen.cols;
    let col = 0;
    let y = box.y;
    let full = false;
    /** Where the next row goes, or null when the box is full. */
    const place = (rowH: number) => {
      if (y + rowH > box.y + box.h + 0.5 && y > box.y) {
        if (col >= chosen.cols - 1) return null;
        col++;
        y = box.y;
      }
      const at = { x: box.x + col * colW, y };
      y += rowH;
      return at;
    };
    const down = h?.up === false;
    if (down) ctx.globalAlpha = 0.45;
    let n = 0;
    let shown = 0;
    outer: for (const g of groups) {
      if (y + HEADER + chosen.rowH > box.y + box.h && y > box.y && col < chosen.cols - 1) {
        col++;
        y = box.y;
      }
      const hp = place(HEADER);
      if (!hp) {
        full = true;
        break;
      }
      const color = factionColor(g.f);
      this.label(`${tFactionShort(g.f)} · ${g.list.length}`, hp.x + 2, hp.y + 12 * k, color, 10, "left", 800);
      ctx.fillStyle = color;
      ctx.globalAlpha = (down ? 0.45 : 1) * 0.35;
      this.snapRect(hp.x + 2, hp.y + 15 * k, colW - 14, 1);
      ctx.globalAlpha = down ? 0.45 : 1;
      for (const c of g.list) {
        // keep the last row for "+N more" if it is needed
        const remaining = units.length - shown;
        const lastSlot = col === chosen.cols - 1 && y + chosen.rowH * 2 > box.y + box.h + 0.5;
        if (lastSlot && remaining > 1) {
          full = true;
          break outer;
        }
        const p = place(chosen.rowH);
        if (!p) {
          full = true;
          break outer;
        }
        this.drawRosterUnit(c, p.x, p.y, colW - 10, chosen, time, n++);
        shown++;
      }
    }
    if (full && shown < units.length) {
      const p = { x: box.x + col * colW, y };
      this.label(`+${units.length - shown} ${t("more")}`, p.x + 6, p.y + 14 * k, HOLO, 11, "left", 800);
      this.hit({ x: p.x, y: p.y, w: colW - 10, h: 20 * k }, { type: "host", id: h!.id });
    }
    ctx.globalAlpha = 1;
  }

  private drawRosterUnit(c: Container, x: number, y: number, w: number, cfg: { rowH: number; sub: boolean; px: number }, time: number, i: number): void {
    const { ctx } = this;
    const running = c.status === "running";
    const k = this.ts;
    const sx = x + 12 * k;
    const bottom = y + cfg.rowH - 3 * k;
    // Stepped animation: idle frames now and then, a hop while busy, probes and BB-8 hover.
    const step = this.reduced ? 0 : Math.floor(time * 2 + i * 1.37);
    let name = FACTION_SPRITE[c.faction];
    let lift = 0;
    if (running) {
      const alt = IDLE_FRAME[c.faction];
      if (alt && (c.faction === "probe" ? step % 2 === 1 : step % 5 === 0)) name = alt;
      if (c.busy && Math.floor(time * 4 + i) % 2 && !this.reduced) lift = cfg.px;
      else if ((c.faction === "probe" || c.faction === "bb8") && !this.reduced && Math.floor(time * 1.5 + i) % 2) lift = cfg.px;
    }
    // Fixable criticals are actionable: a blinking red outline. Criticals with no fix yet: a red mark only.
    const crit = (c.vulns?.fixableCritical ?? 0) > 0;
    const unfixable = !crit && (c.vulns?.critical ?? 0) > 0;
    const variant: Variant = running ? "normal" : "grey";
    if (crit && this.blink(time, 1.5, i * 0.5)) drawSprite(ctx, name, sx, bottom - lift, cfg.px, "crit");
    drawSprite(ctx, name, sx, bottom - lift, cfg.px, variant);
    let right = x + w;
    if (c.update) {
      ctx.fillStyle = HOLO;
      const tx = right - 5 * k;
      const ty = y + cfg.rowH / 2;
      // a stepped triangle, three rows of cells
      for (let row = 0; row < 3; row++) this.snapRect(tx - (row + 1) * 1.6 * k, ty - 5 * k + row * 2.6 * k, (row + 1) * 3.2 * k, 2.6 * k);
      right -= 14 * k;
    }
    if (crit || unfixable) {
      ctx.fillStyle = crit ? "#ef3b30" : "#ff8a80";
      this.snapRect(right - 8 * k, y + cfg.rowH / 2 - 4 * k, 7 * k, 7 * k);
      right -= 12 * k;
    }
    const tx = x + 27 * k;
    const status = !running ? ` · ${t(statusKey(c.status))}` : c.busy ? " · ⚙" : "";
    const color = !running ? "#8a97ad" : c.busy ? HOLO : "#e6e8ec";
    if (cfg.sub) {
      this.fitText(c.name, tx, y + 14 * k, right - tx - 2, color, 12, 800);
      const detail = `${c.image}${c.tag ? `:${c.tag}` : ""}${status}`;
      this.fitText(detail, tx, y + 27 * k, right - tx - 2, "rgba(169,178,191,0.8)", 9, 600);
    } else {
      this.fitText(`${c.name}${status}`, tx, y + cfg.rowH / 2 + 4 * k, right - tx - 2, color, cfg.rowH > 22 * k ? 11.5 : 10.5, 600);
    }
    this.hit({ x, y, w, h: cfg.rowH }, { type: "container", container: c });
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
   * console with their title; idle ones queue at the mission board asking for
   * work; after a while idle they sit on the bench; ended ones wait by the door.
   */
  private drawOffice(sessions: Session[], box: Box, time: number, dt: number, first: number, seen: Set<string>): void {
    const k = this.ts;
    const workers = sessions.filter((s) => s.state === "busy" || s.state === "waiting");
    const rest = sessions.filter((s) => s.state !== "busy" && s.state !== "waiting");
    const nowMs = Date.now();
    const benched = (s: Session) => s.state === "offline" || (s.state === "idle" && nowMs - (s.stateSince ?? nowMs) > BENCH_AFTER_MS);
    const queue = rest.filter((s) => s.state === "idle" && !benched(s)).sort((a, b) => (a.stateSince ?? 0) - (b.stateSince ?? 0));
    const bench = rest.filter(benched).sort((a, b) => (a.stateSince ?? 0) - (b.stateSince ?? 0));
    const gone = rest.filter((s) => s.state === "ended");

    // the floor strip at the bottom: board, queue, bench, door
    const stripH = 52 * k;
    const floor = box.y + box.h - 4 * k;
    const deskArea: Box = { x: box.x, y: box.y, w: box.w, h: Math.max(0, box.h - stripH) };
    const targets = new Map<string, { x: number; y: number; pose: "desk" | "stand" | "sit" | "door" }>();

    // consoles
    const ROW = 42 * k;
    const desks = workers.length || (deskArea.h >= ROW ? 1 : 0);
    const maxCols = Math.max(1, Math.floor(deskArea.w / (160 * k)));
    const cols = Math.min(maxCols, Math.max(1, Math.ceil((desks * ROW) / Math.max(1, deskArea.h))));
    const perCol = Math.max(1, Math.ceil(desks / cols));
    const rowH = Math.min(ROW, Math.max(24 * k, deskArea.h / perCol));
    const colW = Math.min(deskArea.w / cols, 430 * k);
    const deskAt = (i: number) => ({ x: deskArea.x + Math.floor(i / perCol) * colW, y: deskArea.y + (i % perCol) * rowH });
    workers.forEach((s, i) => {
      const d = deskAt(i);
      targets.set(s.id, { x: d.x + 13.5 * k, y: d.y + rowH - 5 * k, pose: "desk" });
    });

    // mission board on the left of the strip
    const boardX = box.x + 2 * k;
    const boardW = 22 * k;
    this.drawMissionBoard(boardX, floor - 34 * k, boardW, 26 * k, time, queue.length > 0);
    // bench on the right, the door at the far right
    const seat = 24 * k;
    const benchW = Math.max(2, bench.length) * seat + 6 * k;
    const doorX = box.x + box.w - 8 * k;
    const benchX = doorX - 14 * k - benchW;
    const queueX0 = boardX + boardW + 12 * k;
    const queueRoom = Math.max(0, benchX - 8 * k - queueX0);
    const gap = queue.length > 1 ? Math.min(26 * k, queueRoom / (queue.length - 1 || 1)) : 0;
    queue.forEach((s, i) => targets.set(s.id, { x: queueX0 + i * gap, y: floor, pose: "stand" }));
    this.drawBench(benchX, floor, benchW);
    bench.forEach((s, i) => targets.set(s.id, { x: benchX + 3 * k + seat / 2 + i * seat, y: floor - 4 * k, pose: "sit" }));
    gone.forEach((s, i) => targets.set(s.id, { x: doorX - i * 5 * k, y: floor, pose: "door" }));
    if (gone.length) this.drawDoor(doorX, floor);

    // consoles first (furniture and titles), then the people on top
    workers.forEach((s, i) => {
      const d = deskAt(i);
      const p = this.walk(s.id, box, targets.get(s.id)!, dt);
      seen.add(s.id);
      this.drawPilot(s, d.x, d.y, colW - 8, rowH, time, first + i, p.arrived);
      if (!p.arrived) this.drawWalker(s, p.x, p.y, time, first + i, p.flip);
    });
    if (!workers.length && desks) this.drawPilot(null, deskAt(0).x, deskAt(0).y, colW - 8, rowH, time, first, false);
    [...queue, ...bench, ...gone].forEach((s, j) => {
      const target = targets.get(s.id)!;
      const p = this.walk(s.id, box, target, dt);
      seen.add(s.id);
      const i = first + workers.length + j;
      if (!p.arrived) this.drawWalker(s, p.x, p.y, time, i, p.flip);
      else this.drawResting(s, p.x, p.y, target.pose, time, i, s === queue[0]);
    });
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
    const box = drawSprite(this.ctx, stride ? "pilotWalk" : "pilotStand", x, y, PILOT_PX * this.ts, ghost ? "ghost" : "normal", flip);
    this.hit(box, { type: "session", session: s });
  }

  /** In the queue, on the bench or by the door. */
  private drawResting(s: Session, x: number, y: number, pose: string, time: number, i: number, front: boolean): void {
    const k = this.ts;
    const ghost = s.state === "offline" || s.state === "ended";
    const variant: Variant = ghost ? "ghost" : "normal";
    const name: SpriteName = pose === "sit" ? "pilotSit" : "pilotStand";
    const box = drawSprite(this.ctx, name, x, y, PILOT_PX * k, variant);
    // the one at the front of the queue asks for work now and then
    if (front && !this.reduced && Math.floor(time / 2 + i) % 3 === 0) {
      this.ctx.fillStyle = "rgba(230,232,236,0.92)";
      this.snapRect(box.x - 9 * k, box.y - 10 * k, 11 * k, 9 * k);
      this.label("?", box.x - 3.5 * k, box.y - 3 * k, "#14141c", 9, "center", 800);
    }
    if (pose === "sit" && s.state === "idle") this.label("z", box.x + box.w + 1 * k, box.y + 4 * k - ((time * 3 + i) % 5) * k, "rgba(169,178,191,0.75)", 8);
    this.hit({ x: box.x - 2, y: box.y - 2, w: box.w + 4, h: box.h + 4 }, { type: "session", session: s });
  }

  private drawMissionBoard(x: number, y: number, w: number, h: number, time: number, busy: boolean): void {
    const { ctx } = this;
    const k = this.ts;
    ctx.fillStyle = "#22283a";
    this.snapRect(x, y, w, h);
    ctx.fillStyle = "rgba(127,227,255,0.16)";
    this.snapRect(x + 2 * k, y + 2 * k, w - 4 * k, h - 4 * k);
    // job slips: one lit at a time while pilots are waiting for work
    const lit = busy && !this.reduced ? Math.floor(time * 1.5) % 4 : -1;
    for (let r = 0; r < 4; r++) {
      ctx.fillStyle = r === lit ? "#bff3ff" : "rgba(127,227,255,0.45)";
      this.snapRect(x + 4 * k, y + (4 + r * 5) * k, w - (r % 2 ? 10 : 8) * k, 2 * k);
    }
    ctx.fillStyle = "#22283a";
    this.snapRect(x + w / 2 - 1 * k, y + h, 2 * k, 8 * k);
  }

  private drawBench(x: number, floor: number, w: number): void {
    const k = this.ts;
    this.ctx.fillStyle = "#3a3c4a";
    this.snapRect(x, floor - 7 * k, w, 3 * k);
    this.ctx.fillStyle = "#22283a";
    this.snapRect(x + 2 * k, floor - 4 * k, 2 * k, 4 * k);
    this.snapRect(x + w - 4 * k, floor - 4 * k, 2 * k, 4 * k);
  }

  private drawDoor(x: number, floor: number): void {
    const k = this.ts;
    this.ctx.fillStyle = "#22283a";
    this.snapRect(x - 6 * k, floor - 34 * k, 14 * k, 34 * k);
    this.ctx.fillStyle = "rgba(127,227,255,0.25)";
    this.snapRect(x - 4 * k, floor - 32 * k, 10 * k, 32 * k);
  }

  private drawPilot(s: Session | null, x: number, y: number, w: number, h: number, time: number, i: number, seated: boolean): void {
    const { ctx } = this;
    const busy = s?.state === "busy";
    const waiting = s?.state === "waiting";
    const ghost = s?.state === "offline" || s?.state === "ended";
    const typing = busy && !this.reduced && Math.floor(time * 4 + i) % 2 === 1;
    const k = this.ts;
    const px = (h >= 38 * k ? 2.6 : 2) * k;
    const desk = y + h - 6 * k;
    // the console: a desk the pilot's hands rest on, with a screen strip on its front
    ctx.fillStyle = "#22283a";
    this.snapRect(x, desk - 1 * k, 27 * k, 6 * k);
    ctx.fillStyle = busy ? (typing ? "#bff3ff" : HOLO) : waiting ? "#ffe27a" : "rgba(127,227,255,0.22)";
    this.snapRect(x + 3 * k, desk + 1.5 * k, 21 * k, 2 * k);
    if (!s) return;
    const sprite = seated ? drawSprite(ctx, typing ? "rebelB" : "rebelA", x + 13.5 * k, desk + 1 * k, px, ghost ? "ghost" : "normal") : { x: x + 2 * k, y: desk - 24 * k, w: 23 * k, h: 24 * k };
    if (waiting && seated) {
      const by = sprite.y - 3 * k - (this.blink(time, 2) ? 0 : 2);
      ctx.fillStyle = "#ffe27a";
      this.snapRect(x + 20 * k, by - 9 * k, 11 * k, 11 * k);
      this.label("!", x + 25.5 * k, by, "#14141c", 10, "center", 800);
    }
    // Remote Control tag on the right
    const tagW = 22 * k;
    const tagX = x + w - tagW;
    const tagY = y + 6 * k;
    const rcColor = s.rc === true ? HOLO : s.rc === false ? "#ef3b30" : "#6b7482";
    ctx.strokeStyle = rcColor;
    ctx.lineWidth = 1;
    if (s.rc === null) ctx.setLineDash([2, 2]);
    ctx.strokeRect(tagX, tagY, tagW, 13 * k);
    ctx.setLineDash([]);
    if (s.rc === true) {
      ctx.fillStyle = "rgba(127,227,255,0.18)";
      ctx.fillRect(tagX, tagY, tagW, 13 * k);
    }
    this.label("RC", tagX + tagW / 2, tagY + 10 * k, rcColor, 9, "center", 800);
    if (s.rc === false) {
      ctx.strokeStyle = rcColor;
      ctx.beginPath();
      ctx.moveTo(tagX + 2, tagY + 11 * k);
      ctx.lineTo(tagX + tagW - 2, tagY + 2 * k);
      ctx.stroke();
    }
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
      // in a place of its own the machine is obvious; next to the pod or in the hangar it is not
      const own = ["bridge", "planet1", "planet2"].includes(this.placeOf(s.host) ?? "");
      const where = own ? s.project : `${s.host} · ${s.project}`;
      const sub = `${where} · ${tSessionState(s.state)}${s.stateSince ? ` ${ago(s.stateSince)}` : ""}`;
      this.fitText(sub, nx, y + 29 * k, maxW, waiting ? "rgba(255,226,122,0.85)" : "rgba(169,178,191,0.8)", 9, 600);
    }
    this.hit({ x, y, w, h }, { type: "session", session: s });
  }

  private drawThreats(hosts: HostState[], time: number): void {
    const { ctx } = this;
    for (const h of hosts) {
      const place = this.placeOf(h.id);
      const anchor = place ? this.anchors.threats[place] : undefined;
      if (!anchor) continue;
      const threatened = h.containers.filter((c) => (c.vulns?.fixableCritical ?? 0) > 0);
      const count = Math.min(6, threatened.length);
      for (let i = 0; i < count; i++) {
        const speed = 0.18 + (i % 3) * 0.05;
        const a = time * speed + (i / count) * Math.PI * 2;
        const x = anchor.cx + Math.cos(a) * anchor.rx;
        const y = anchor.cy + Math.sin(a) * anchor.ry;
        // side view, flipped when flying left; never rotated (rotation smears pixels)
        const dx = -Math.sin(a) * anchor.rx;
        const box = drawSprite(ctx, "sithFighter", x, y + 7, 3, "normal", dx < 0);
        this.hit({ x: box.x - 4, y: box.y - 4, w: box.w + 8, h: box.h + 8 }, { type: "sith", host: h.id });
      }
      // Critical alerts: the Sith lord (red blade, red halo). Warnings: an
      // inquisitor (orange blade, no halo), beside the lord when both fire.
      // Info alerts only show in the panel.
      const firing = h.alerts.filter((a) => a.state === "Alerting");
      const critical = firing.filter((a) => a.level === "critical");
      const warning = firing.filter((a) => a.level === "warning");
      const { x, y } = anchor.lord;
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

  /** The home network: a sensor room with a radar; every device on the LAN is a blip. */
  private drawLanRoom(time: number): void {
    const { ctx } = this;
    const st = this.state;
    const lan = st?.lan ?? [];
    const src = st?.sources.lan;
    const box = L.lan;
    // the walls stay neutral: a failed scan is not the network being down
    this.room(box, t("lanRoom"), undefined, "#081316", "#3f7f86", src?.ok ? true : null);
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
    if (!lan.length) this.label(src?.ok === false ? t("lanScanFailed") : t("lanScanning"), L.lanRoster.x + 4, L.lanRoster.y + 20, "rgba(127,227,255,0.6)", 11, "left", 600);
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
    case "sith": return `x:${p.host}`;
    case "alerts": return `a:${p.host}`;
    case "gate": return "g";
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

/** How many columns a roster needs at this row height (same placement as drawRoster). */
function rosterColumns(groupSizes: number[], rowH: number, header: number, height: number): number {
  let cols = 1;
  let y = 0;
  const place = (h: number) => {
    if (y + h > height + 0.5 && y > 0) {
      cols++;
      y = 0;
    }
    y += h;
  };
  for (const n of groupSizes) {
    if (y + header + rowH > height && y > 0) {
      cols++;
      y = 0;
    }
    place(header);
    for (let i = 0; i < n; i++) place(rowH);
  }
  return cols;
}
