// The larger props of the map (the Falcon, the holotable, the computer's eye, the
// grogu pod, the gate), painted cell by cell like the sprites so they share the
// same crisp pixel look. One cell = CELL world units. Each is built once.

import { pixelCanvas } from "./sprites.ts";

export const CELL = 2;

const memo = new Map<string, HTMLCanvasElement>();
function once(key: string, make: () => HTMLCanvasElement): HTMLCanvasElement {
  let c = memo.get(key);
  if (!c) {
    c = make();
    memo.set(key, c);
  }
  return c;
}

const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];
const dither = (x: number, y: number) => BAYER[y & 3][x & 3] / 16;

/** Adds a one-cell dark outline around whatever `inside` paints. */
function withOutline(w: number, h: number, inside: (x: number, y: number) => string | null, edge = "#14141c"): HTMLCanvasElement {
  const grid: (string | null)[][] = [];
  for (let y = 0; y < h; y++) {
    grid.push([]);
    for (let x = 0; x < w; x++) grid[y].push(inside(x, y));
  }
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && grid[y][x] !== null;
  return pixelCanvas(w, h, (x, y) => {
    if (grid[y][x]) return grid[y][x];
    return at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1) ? edge : null;
  });
}

/**
 * The Falcon seen from above, top-left at (x-72, y-72) of its centre: saucer,
 * two front prongs, cockpit tube with a porthole (lit glass is drawn over it).
 */
/** Cells; the porthole is absolute, on the cockpit tube to the lower right. */
export const FALCON = { w: 92, h: 76, cx: 36, cy: 36, porthole: { x: 75, y: 66, r: 7 } };

export function falconArt(alive: boolean): HTMLCanvasElement {
  return once(`falcon:${alive}`, () => {
    const pal = alive
      ? { hull: "#8d939e", ring: "#b8bec8", core: "#9aa1ac", hi: "#d5dae2", panel: "#6f7580", tube: "#a7adb7", glass: "#14223a" }
      : { hull: "#55585f", ring: "#6a6e75", core: "#5b5f66", hi: "#7a7e85", panel: "#44474d", tube: "#60646b", glass: "#101420" };
    const { cx, cy, porthole: ph } = FALCON;
    return withOutline(FALCON.w, FALCON.h, (x, y) => {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const d = Math.hypot(dx, dy);
      const pd = Math.hypot(x + 0.5 - ph.x, y + 0.5 - ph.y);
      if (pd <= ph.r) return pd <= ph.r - 1.5 ? pal.glass : pal.tube;
      // the gap between the prongs, open to the floor
      if (dx >= 31 && dy >= -8 && dy < 8) return null;
      const prong = dx >= 20 && dx < 55 && ((dy >= -23 && dy < -8) || (dy >= 8 && dy < 23));
      const tube = dx >= 11 && dx < 36 && dy >= 26 && dy < 34;
      if (d > 35 && !prong && !tube) return null;
      if (tube) return pal.tube;
      if (prong) return dy < 0 && dy < -20 ? pal.hi : pal.hull;
      // radial hull panels
      const a = Math.atan2(dy, dx);
      for (let k = 0; k < 6; k++) {
        let da = Math.abs(a - (k - 2.5) * 1.047);
        da = Math.min(da, Math.PI * 2 - da);
        if (d > 12 && d < 33 && da * d < 0.6) return pal.panel;
      }
      if (d <= 11) return pal.core;
      if (d <= 25) return pal.ring;
      // light from the top-left
      if ((-dx - dy) / d > 0.85 && d > 29) return pal.hi;
      return pal.hull;
    });
  });
}

/** The holotable: a round table seen at an angle, top-left at (x-76, y-20). */
export const TABLE = { w: 76, h: 24 };

export function tableArt(): HTMLCanvasElement {
  return once("table", () =>
    withOutline(TABLE.w, TABLE.h, (x, y) => {
      const wx = x + 0.5 - 38;
      const wy = y + 0.5 - 10; // table top centre (world y) is 10 cells from the top
      const top = (wx / 35) ** 2 + (wy / 9) ** 2;
      const base = (wx / 37) ** 2 + ((wy - 2) / 11) ** 2;
      const ring = (wx / 20) ** 2 + (wy / 4.5) ** 2;
      if (top <= 1) {
        if (ring <= 1.12 && ring >= 0.8) return "#7fe3ff";
        return wy < -5 ? "#4a5c80" : "#3b4a66";
      }
      if (base <= 1) return "#273246";
      return null;
    }),
  );
}

/** The computer room's red eye, in three intensities (0 dark … 2 bright). */
export function eyeArt(level: 0 | 1 | 2): HTMLCanvasElement {
  return once(`eye:${level}`, () => {
    const iris = ["#5a1a14", "#c23a28", "#ff5a3c"][level];
    const halo = ["rgba(255,60,40,0)", "rgba(255,60,40,0.25)", "rgba(255,60,40,0.45)"][level];
    return pixelCanvas(18, 18, (x, y) => {
      const d = Math.hypot(x + 0.5 - 9, y + 0.5 - 9);
      if (d <= 3 && x === 8 && y === 7) return "#ffd0c8";
      if (d <= 3) return iris;
      if (d <= 5.5) return "#14141c";
      if (d <= 8.5 && dither(x, y) < 0.5) return halo;
      return null;
    });
  });
}

/** The floating pod grogu sits in, and the glow under it. */
export function podArt(active: boolean): HTMLCanvasElement {
  return once(`pod:${active}`, () =>
    withOutline(26, 9, (x, y) => {
      const dx = x + 0.5 - 13;
      if (y === 0 || y === 1) return Math.abs(dx) <= 12 ? "#c4c9d1" : null;
      const bowl = (dx / 12) ** 2 + ((y - 1.5) / 6.5) ** 2 <= 1;
      if (!bowl) return null;
      if (y >= 5 && y <= 5 && Math.abs(dx) <= 1.5) return active ? "#ffe27a" : "#6b7482";
      return dx < -6 && y < 4 ? "#a9aeb8" : "#8d939e";
    }),
  );
}

export function podGlowArt(active: boolean): HTMLCanvasElement {
  return once(`podglow:${active}`, () =>
    pixelCanvas(30, 12, (x, y) => {
      const d = ((x + 0.5 - 15) / 15) ** 2 + ((y + 0.5 - 4) / 7) ** 2;
      if (d > 1) return null;
      const a = (active ? 0.5 : 0.18) * (1 - d);
      return dither(x, y) < a * 2 ? `rgba(127,227,255,${active ? 0.45 : 0.2})` : null;
    }),
  );
}

/** The gate: a ring of eight segments that steps round (three frames), with a bright core. */
export function gateArt(frame: number, blocked: boolean): HTMLCanvasElement {
  const f = frame % 3;
  return once(`gate:${f}:${blocked}`, () =>
    pixelCanvas(28, 28, (x, y) => {
      const dx = x + 0.5 - 14;
      const dy = y + 0.5 - 14;
      const d = Math.hypot(dx, dy);
      if (d <= 3) return "#ffffff";
      if (d <= 5) return "#e0c4ff";
      if (d <= 7.5) return dither(x, y) < 0.6 ? "#b06cff" : "#7c4fc0";
      if (d >= 9 && d <= 12.5) {
        const seg = Math.floor(((Math.atan2(dy, dx) + Math.PI) / (Math.PI * 2)) * 8) % 8;
        const lit = (seg + f) % 3 === 0;
        if (blocked) return lit ? "#ff8a80" : "#8c1c17";
        return lit ? "#e0c4ff" : seg % 2 ? "#7c4fc0" : "#4a2a6e";
      }
      return null;
    }),
  );
}

/** A beacon lamp: a 3x3 coloured core in a dark housing. */
export function lampArt(color: string): HTMLCanvasElement {
  return once(`lamp:${color}`, () =>
    pixelCanvas(5, 5, (x, y) => {
      const edge = x === 0 || y === 0 || x === 4 || y === 4;
      if (edge) return (x === 0 || x === 4) && (y === 0 || y === 4) ? null : "#22283a";
      return x === 1 && y === 1 ? "#ffffff" : color;
    }),
  );
}

/** A fuel tank with a glass front; what it holds is drawn over the glass. */
export const TANK = { w: 16, glass: { x: 4, y: 4, w: 8 } };

export function tankArt(h: number, known: boolean): HTMLCanvasElement {
  return once(`tank:${h}:${known}`, () =>
    withOutline(TANK.w, h, (x, y) => {
      const { glass: g } = TANK;
      if (x === 0 || x === TANK.w - 1) return null;
      if (y === 0) return x >= 6 && x <= 9 ? "#a9b2bf" : null; // the valve
      if (y >= h - 2) return y < h - 1 && (x === 3 || x === 12) ? "#6b7482" : null; // feet
      const corner = (y === 1 || y === h - 3) && (x <= 2 || x >= TANK.w - 3);
      if (corner) return null;
      if (x >= g.x && x < g.x + g.w && y >= g.y && y < h - 5) return known ? "#07131f" : "#22283a";
      if (y === 3 || y === h - 4) return "#4a5468"; // the bands
      return x <= 2 ? "#a9b2bf" : x >= TANK.w - 3 ? "#4a5468" : "#6b7482";
    }),
  );
}

/** A rack of the fuel store, ten shelves of `shelf` cells; the barrels are drawn over it. */
export const RACK = { w: 16, shelves: 10, inner: { x: 2, y: 2, w: 12 } };
export const rackHeight = (shelf: number) => RACK.inner.y + RACK.shelves * shelf + 1;

export function rackArt(shelf: number, known: boolean): HTMLCanvasElement {
  return once(`rack:${shelf}:${known}`, () =>
    pixelCanvas(RACK.w, rackHeight(shelf), (x, y) => {
      const { inner } = RACK;
      if (x === 0 || x === RACK.w - 1) return "#14141c";
      if (x < inner.x || x >= inner.x + inner.w) return "#6b7482"; // the posts
      const row = y - inner.y;
      if (row < 0) return y === 0 ? "#6b7482" : known ? "#07131f" : "#22283a";
      return row % shelf === shelf - 1 || row >= RACK.shelves * shelf ? "#4a5468" : known ? "#07131f" : "#22283a";
    }),
  );
}

// --- home LAN devices ---------------------------------------------------------------

/** 9x9 icons of what each kind of device looks like. */
const LAN_ICONS: Record<string, string[]> = {
  router: [
    ".k.....k.",
    ".k.....k.",
    ".k.....k.",
    "kkkkkkkkk",
    "kgggggggk",
    "kgGgGgGgk",
    "kgggggggk",
    "kkkkkkkkk",
    ".........",
  ],
  network: [
    ".........",
    "..kkkkk..",
    ".klllllk.",
    "klllllllk",
    "kllllGllk",
    "kgggggggk",
    ".kgggggk.",
    "..kkkkk..",
    ".........",
  ],
  server: [
    ".kkkkkkk.",
    ".kgggggk.",
    ".kgGgbbk.",
    ".kgggggk.",
    ".kgGgbbk.",
    ".kgggggk.",
    ".kgGgbbk.",
    ".kgggggk.",
    ".kkkkkkk.",
  ],
  nas: [
    ".kkkkkkk.",
    ".kbbbbbk.",
    ".kgggGgk.",
    ".kbbbbbk.",
    ".kgggGgk.",
    ".kbbbbbk.",
    ".kgggGgk.",
    ".kgggggk.",
    ".kkkkkkk.",
  ],
  vm: [
    ".s.s.s.s.",
    "s.......s",
    "..sssss..",
    "s.s...s.s",
    "..sssss..",
    "s.s...s.s",
    "..sssss..",
    "s.......s",
    ".s.s.s.s.",
  ],
  pc: [
    "kkkkkkkkk",
    "kbbbbbbbk",
    "kbsssssbk",
    "kbsssssbk",
    "kbbbbbbbk",
    "kkkkkkkkk",
    "...kgk...",
    ".kkkkkkk.",
    ".........",
  ],
  phone: [
    "..kkkkk..",
    "..kbbbk..",
    "..kbssk..",
    "..kbssk..",
    "..kbssk..",
    "..kbbbk..",
    "..kglgk..",
    "..kkkkk..",
    ".........",
  ],
  tv: [
    "kkkkkkkkk",
    "kbssssbbk",
    "kbsssssbk",
    "kbbsssssk",
    "kbbbbbbbk",
    "kkkkkkkkk",
    ".k.....k.",
    ".........",
    ".........",
  ],
  speaker: [
    "..kkkkk..",
    ".kssssck.",
    ".kbbbbbk.",
    ".kgbgbgk.",
    ".kbgbgbk.",
    ".kgbgbgk.",
    ".kbbbbbk.",
    "..kkkkk..",
    ".........",
  ],
  printer: [
    "..kkkkk..",
    "..klllk..",
    "kkkkkkkkk",
    "kgggggggk",
    "kggggGgGk",
    "kkkkkkkkk",
    ".klllllk.",
    ".kkkkkkk.",
    ".........",
  ],
  camera: [
    ".........",
    "kkkkkkk..",
    "kgggggkk.",
    "kgbsbgkkk",
    "kgggggkk.",
    "kkkkkkk..",
    "...kgk...",
    "..kkkkk..",
    ".........",
  ],
  iot: [
    "...kkk...",
    "..kyyyk..",
    ".kyywyyk.",
    ".kyyyyyk.",
    "..kyyyk..",
    "...klk...",
    "...kgk...",
    "...kkk...",
    ".........",
  ],
  unknown: [
    ".kkkkkkk.",
    ".kgggggk.",
    ".kgkkkgk.",
    ".kgggkgk.",
    ".kggkggk.",
    ".kgggggk.",
    ".kggkggk.",
    ".kkkkkkk.",
    ".........",
  ],
};

const LAN_COLORS: Record<string, string> = {
  k: "#14141c", g: "#8d939e", l: "#d5dae2", b: "#1a2a44", s: "#7fe3ff", G: "#5cff8a", y: "#ffe27a", w: "#ffffff", c: "#3fd0ff",
};

const grey = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const v = Math.round(((n >> 16) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11) * 0.55 + 20);
  return `rgb(${v},${v},${v + 6})`;
};

export const LAN_ICON = 9;

/** The icon of a kind of LAN device; greyed out when it is not on the network now. */
export function lanIconArt(kind: string, online: boolean): HTMLCanvasElement {
  return once(`lan:${kind}:${online}`, () => {
    const grid = LAN_ICONS[kind] ?? LAN_ICONS.unknown;
    return pixelCanvas(LAN_ICON, LAN_ICON, (x, y) => {
      const ch = grid[y][x];
      const c = LAN_COLORS[ch];
      if (!c) return null;
      return online || ch === "k" ? c : grey(c);
    });
  });
}
