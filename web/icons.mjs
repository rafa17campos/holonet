// Draws the app icons (web/public/*.png) from code, like the rest of the art.
// Run it after changing the drawing: node web/icons.mjs
import { writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

const CELLS = 32;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const STARS = new Set(["3,5", "27,4", "6,26", "28,24", "24,28", "4,15", "15,2", "9,3", "29,13", "17,29"]);

/** A planet with a holographic ring, one colour per cell. */
function cell(x, y) {
  const dx = x + 0.5 - 16;
  const dy = y + 0.5 - 16;
  // the ring: a tilted ellipse, in front of the planet below its middle
  const u = dx * 0.94 + dy * 0.34;
  const v = (dy * 0.94 - dx * 0.34) * 3.1;
  const ring = Math.hypot(u, v);
  const onRing = ring > 10.2 && ring < 13.8;
  const r = Math.hypot(dx, dy);
  if (onRing && (v > 0 || r > 8)) return v > 0 ? [191, 243, 255] : [80, 160, 200];
  if (r <= 8) {
    const light = (-dx * 0.55 - dy * 0.6 + Math.sqrt(64 - Math.min(64, r * r)) * 0.58) / 8 + (BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5) * 0.25;
    return light > 0.75 ? [255, 226, 170] : light > 0.4 ? [217, 164, 88] : light > 0.05 ? [150, 100, 58] : [78, 50, 48];
  }
  return STARS.has(`${x},${y}`) ? [150, 175, 215] : [6, 10, 24];
}

function png(size, scale) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const off = (CELLS - CELLS / scale) / 2;
  for (let y = 0, i = 0; y < size; y++) {
    raw[i++] = 0;
    for (let x = 0; x < size; x++) {
      const at = (p) => Math.floor((p / size) * (CELLS / scale) + off);
      for (const c of cell(at(x), at(y))) raw[i++] = c;
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const out = new URL("./public/", import.meta.url);
writeFileSync(new URL("icon-192.png", out), png(192, 1));
writeFileSync(new URL("icon-512.png", out), png(512, 1));
// maskable: Android may cut it to a circle of 80 %, so everything is smaller
writeFileSync(new URL("icon-maskable.png", out), png(512, 0.8));
writeFileSync(new URL("apple-touch-icon.png", out), png(180, 1));
