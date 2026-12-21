// Backdrops painted once, cell by cell: the floor and wall of each room, the
// window of the base and the nebula behind everything. Kept dark and low in
// contrast on purpose: names are written on top of them.

import { CELL } from "./art.ts";
import { cellHash, fbm, planet } from "./sprites.ts";

type RGB = [number, number, number];
export type RoomTheme = "base" | "bridge" | "computer" | "hangar" | "lan";

interface Light {
  /** Room units from the top-left corner. */
  x: number;
  y: number;
  r: number;
  color: RGB;
}

const THEMES: Record<RoomTheme, { floor: RGB; seam: RGB; wall: RGB; tile: number }> = {
  base: { floor: [17, 23, 40], seam: [12, 17, 31], wall: [44, 52, 72], tile: 16 },
  bridge: { floor: [16, 25, 47], seam: [11, 18, 37], wall: [40, 58, 92], tile: 12 },
  computer: { floor: [25, 17, 31], seam: [17, 11, 22], wall: [66, 38, 58], tile: 10 },
  hangar: { floor: [23, 29, 27], seam: [16, 21, 19], wall: [52, 66, 55], tile: 18 },
  lan: { floor: [10, 27, 31], seam: [6, 17, 20], wall: [30, 66, 71], tile: 10 },
};

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (x: number, y: number) => BAYER[(y & 3) * 4 + (x & 3)] / 16;

/** Height of the wall at the top of a room, in world units: its title goes there. */
export const WALL_H = 24;

const cache = new Map<string, HTMLCanvasElement>();

function paint(w: number, h: number, at: (x: number, y: number) => [number, number, number, number]): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(w, h);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      const c = at(x, y);
      img.data[i] = c[0];
      img.data[i + 1] = c[1];
      img.data[i + 2] = c[2];
      img.data[i + 3] = c[3];
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** A room of `w` x `h` world units: plated wall on top, tiled floor, light pools, and a landing pad if asked. */
export function roomArt(theme: RoomTheme, w: number, h: number, lights: Light[] = [], pad?: { x: number; y: number; r: number }): HTMLCanvasElement {
  const key = `${theme}:${w}x${h}`;
  const old = cache.get(key);
  if (old) return old;
  const T = THEMES[theme];
  const cw = Math.round(w / CELL);
  const ch = Math.round(h / CELL);
  const wall = WALL_H / CELL;
  const canvas = paint(cw, ch, (x, y) => {
    let c: RGB;
    if (y < wall) {
      // plates with a bright top edge, rivets and a dark foot
      const px = x % 28;
      const k = y === 0 ? 1.25 : y === wall - 1 ? 0.35 : y === wall - 2 ? 0.6 : px === 0 ? 0.55 : px === 1 ? 1.12 : 0.82;
      const rivet = (px === 3 || px === 26) && (y === 2 || y === wall - 4);
      c = T.wall.map((v) => v * (rivet ? 1.35 : k)) as RGB;
    } else {
      const tx = Math.floor(x / T.tile);
      const ty = Math.floor((y - wall) / T.tile);
      const ix = x % T.tile;
      const iy = (y - wall) % T.tile;
      const seam = ix === 0 || iy === 0;
      const shade = 0.9 + cellHash(tx, ty, 5) * 0.2;
      c = (seam ? T.seam : T.floor.map((v) => v * shade)) as RGB;
      if (!seam && (ix === 1 || iy === 1)) c = c.map((v) => v * 1.1) as RGB;
      // a few plates are grates
      if (!seam && cellHash(tx, ty, 9) > 0.95 && ix > 2 && iy > 2 && ix < T.tile - 2 && iy % 2) c = c.map((v) => v * 0.8) as RGB;
      // the wall's shadow on the floor
      const under = y - wall;
      if (under < 5) c = c.map((v) => v * (0.55 + under * 0.09)) as RGB;
      if (pad) {
        const d = Math.hypot(x * CELL - pad.x, y * CELL - pad.y);
        const a = Math.atan2(y * CELL - pad.y, x * CELL - pad.x);
        if (Math.abs(d - pad.r) < 2.5 && Math.floor(((a + Math.PI) / (Math.PI * 2)) * 36) % 2) c = [112, 94, 38];
        else if (d < pad.r - 5) c = c.map((v) => v * 1.12) as RGB;
      }
      for (const l of lights) {
        const d = Math.hypot((x * CELL - l.x) / l.r, (y * CELL - l.y) / (l.r * 0.8));
        if (d >= 1) continue;
        const step = Math.floor((1 - d) * 5 + bayer(x, y)) / 5;
        c = c.map((v, i) => v + l.color[i] * step) as RGB;
      }
    }
    return [c[0], c[1], c[2], 255];
  });
  cache.set(key, canvas);
  return canvas;
}

/** The big window of the base: space outside, with a planet rising. */
export function windowArt(w: number, h: number): HTMLCanvasElement {
  const key = `window:${w}x${h}`;
  const old = cache.get(key);
  if (old) return old;
  const cw = Math.round(w / CELL);
  const ch = Math.round(h / CELL);
  const canvas = paint(cw, ch, (x, y) => {
    if (x < 2 || y < 2 || x >= cw - 2 || y >= ch - 2) return [x < 2 || y < 2 ? 92 : 58, x < 2 || y < 2 ? 106 : 68, x < 2 || y < 2 ? 136 : 92, 255];
    const n = fbm(x / 22, y / 12, 21) + (bayer(x, y) - 0.5) * 0.09;
    const star = cellHash(x, y, 77);
    if (star > 0.992) return star > 0.997 ? [255, 255, 255, 255] : [150, 175, 215, 255];
    return n > 0.6 ? [54, 32, 86, 255] : n > 0.52 ? [32, 24, 62, 255] : n > 0.44 ? [17, 18, 44, 255] : [7, 9, 24, 255];
  });
  const ctx = canvas.getContext("2d")!;
  ctx.save();
  ctx.beginPath();
  ctx.rect(2, 2, cw - 4, ch - 4);
  ctx.clip();
  ctx.drawImage(planet("tatooine", 26), Math.round(cw * 0.7), Math.round(ch * 0.42));
  ctx.drawImage(planet("dead", 5), Math.round(cw * 0.56), 6);
  ctx.restore();
  // mullions
  ctx.fillStyle = "#343e56";
  for (const f of [1 / 3, 2 / 3]) ctx.fillRect(Math.round(cw * f), 2, 2, ch - 4);
  cache.set(key, canvas);
  return canvas;
}

/** World rectangle the nebula covers, and its cell size. */
export const NEBULA = { x: -500, y: -300, w: 2600, h: 1900, cell: 5 };

export function nebulaArt(): HTMLCanvasElement {
  const old = cache.get("nebula");
  if (old) return old;
  const w = NEBULA.w / NEBULA.cell;
  const h = NEBULA.h / NEBULA.cell;
  const canvas = paint(w, h, (x, y) => {
    const n = fbm(x / 90, y / 60, 41);
    const m = fbm(x / 34 + 9, y / 26, 13);
    // thick to the right, where the planets are; nothing at the edges
    const edge = Math.min(1, Math.min(x, w - x) / 70, Math.min(y, h - y) / 50);
    const d = (n * 0.75 + m * 0.35 - 0.47) * 3 * edge + (bayer(x, y) - 0.5) * 0.16;
    if (d <= 0.08) return [0, 0, 0, 0];
    const band = Math.min(3, Math.floor(d * 4));
    const violet = fbm(x / 70 + 40, y / 70, 5) > 0.47;
    const c: RGB = violet ? [104, 52, 170] : [34, 92, 160];
    return [c[0], c[1], c[2], 20 + band * 15];
  });
  cache.set("nebula", canvas);
  return canvas;
}
