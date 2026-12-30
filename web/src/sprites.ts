// Pixel-art sprites, drawn from character grids. Original designs.
// Each sprite is rendered once to an offscreen canvas (1 px per cell) and
// scaled up with smoothing disabled.

const PALETTE: Record<string, string> = {
  w: "#e6e8ec", W: "#ffffff", k: "#14141c", K: "#3a3c4a", l: "#a9b2bf", L: "#6b7482",
  g: "#d9ab3a", G: "#9c7622", b: "#3d74e0", B: "#27427f", r: "#ef3b30", R: "#8c1c17",
  o: "#ec7d25", O: "#a4531a", y: "#ffe27a", c: "#80552f", C: "#4f341f", v: "#5cff8a",
  V: "#5f7f57", s: "#efc09a", h: "#5b3b1f", e: "#7fe3ff", n: "#93c46d", N: "#5f8f45",
  t: "#d8c49a", T: "#a48f63", p: "#b06cff",
  m: "#4a2a6e", // deep violet: Sith hull shadow
  M: "#7c4fc0", // violet rim: Sith hull light
  d: "#22283a", // consoles and housings
};

const GRIDS = {
  rebelA: [
    "..wwoww..",
    ".wwwowww.",
    ".wkkkkkw.",
    ".wsksksw.",
    "..wsssw..",
    "...KsK...",
    ".ooooooo.",
    "ooKoWoKoo",
    "oo.ooo.oo",
    "ss.....ss",
  ],
  rebelB: [
    "..wwoww..",
    ".wwwowww.",
    ".wkkkkkw.",
    ".wsksksw.",
    "..wsssw..",
    "...KsK...",
    ".ooooooo.",
    "ooKoWoKoo",
    "so.ooo.oo",
    ".s.....ss",
  ],
  pilotStand: [
    "..wwoww..",
    ".wwwowww.",
    ".wkkkkkw.",
    ".wsksksw.",
    "..wsssw..",
    "...KsK...",
    ".ooooooo.",
    "ooKoWoKoo",
    "oo.ooo.oo",
    "oo.ooo.oo",
    "s..OOO..s",
    "..oo.oo..",
    "..oo.oo..",
    "..oo.oo..",
    "..KK.KK..",
  ],
  pilotWalk: [
    "..wwoww..",
    ".wwwowww.",
    ".wkkkkkw.",
    ".wsksksw.",
    "..wsssw..",
    "...KsK...",
    ".ooooooo.",
    "ooKoWoKoo",
    "oo.ooo.oo",
    "oo.ooo.oo",
    ".s.OOO.s.",
    "..oo.oo..",
    ".oo...oo.",
    ".oo...oo.",
    "KK.....KK",
  ],
  pilotSit: [
    "..wwoww..",
    ".wwwowww.",
    ".wkkkkkw.",
    ".wsksksw.",
    "..wsssw..",
    "...KsK...",
    ".ooooooo.",
    "ooKoWoKoo",
    "oo.ooo.oo",
    "ss.ooo.ss",
    "..OOOOO..",
    ".ooooooo.",
    ".oo...oo.",
    ".KK...KK.",
  ],
  protocol: [
    "...ggg...",
    "..ggggg..",
    "..gyGyg..",
    "..ggggg..",
    "...GgG...",
    ".ggggggg.",
    "g.gGgGg.g",
    "g.ggggg.g",
    "G.GgggG.G",
    "..gg.gg..",
    "..gg.gg..",
    "..GG.GG..",
  ],
  protocol2: [
    "...ggg...",
    "..ggggg..",
    "..gGGGg..",
    "..ggggg..",
    "...GgG...",
    ".ggggggg.",
    "g.gGgGg.g",
    "g.ggggg.g",
    "G.GgggG.G",
    "..gg.gg..",
    "..gg.gg..",
    "..GG.GG..",
  ],
  astromech: [
    "..lllll..",
    ".lbblklb.",
    ".lllllll.",
    ".wbwwwbw.",
    ".wbwbwbw.",
    ".wwwwwww.",
    ".wbwwwbw.",
    "ww.www.ww",
    "ww.www.ww",
    "ll.....ll",
  ],
  astromech2: [
    "..lllll..",
    ".lbblelb.",
    ".lllllll.",
    ".wbwwwbw.",
    ".wbwbwbw.",
    ".wwwwwww.",
    ".wbwwwbw.",
    "ww.www.ww",
    "ww.www.ww",
    "ll.....ll",
  ],
  probe: [
    "....l....",
    "..llllL..",
    ".lllLLLK.",
    ".lLrRrLK.",
    ".LLLLLKK.",
    "..KLLLK..",
    ".L.L.L.L.",
    ".L.K.K.L.",
    "L..K.K..L",
    "K.......K",
  ],
  probe2: [
    "....l....",
    "..llllL..",
    ".lllLLLK.",
    ".lLRrRLK.",
    ".LLLLLKK.",
    "..KLLLK..",
    "..LL.LL..",
    ".L.K.K.L.",
    ".L.K.K.L.",
    "K.......K",
  ],
  trooper: [
    "..wwwww..",
    ".wwwwwww.",
    ".wkkkkkw.",
    ".wwwlwww.",
    "..lKlKl..",
    "...lll...",
    ".wwwwwww.",
    "w.wKKKw.w",
    "w.wwwww.w",
    "l.KlllK.l",
    "..ww.ww..",
    "..ww.ww..",
    "..KK.KK..",
  ],
  hunter: [
    "...CCC...",
    "..CcccC..",
    ".CcccccC.",
    ".CeKcKeC.",
    ".CcLLLcC.",
    "..cLLLc..",
    ".VVVVVVV.",
    "V.VCVVV.V",
    "V.VVCVV.V",
    "L.CCCCC.L",
    "..VV.VV..",
    "..VV.VV..",
    "..CC.CC..",
  ],
  jawa: [
    "....c....",
    "...ccc...",
    "..ccccc..",
    ".cckkkcc.",
    ".ckykykc.",
    ".cckkkcc.",
    "..ccccc..",
    ".ccccccc.",
    ".ccccccc.",
    "ccccccccc",
    "ccccccccc",
    ".C.C.C.C.",
  ],
  jawa2: [
    "....c....",
    "...ccc...",
    "..ccccc..",
    ".cckkkcc.",
    ".ckokokc.",
    ".cckkkcc.",
    "..ccccc..",
    ".ccccccc.",
    ".ccccccc.",
    "ccccccccc",
    "ccccccccc",
    ".C.C.C.C.",
  ],
  bb8: [
    "...www...",
    "..wkwow..",
    "..wwwww..",
    "...ooo...",
    ".wwwwwww.",
    "wwoooowww",
    "wowwwwoww",
    "wowwwwoww",
    "wwoooowww",
    ".wwwwwww.",
    "..wwwww..",
  ],
  sithFighter: [
    "MMm........",
    ".MmM.......",
    "..mKKKKl...",
    "rRKKKrKKKl.",
    "..mKKKKl...",
    ".MmM.......",
    "MMm........",
  ],
  shuttle: [
    "....ll.......",
    "...llll......",
    "eKllllllll...",
    "eKlLLlllleel.",
    "eKllllllllll.",
    "...LLLLLL....",
    "....KK.KK....",
  ],
  // a fuel tanker: three full barrels between the cockpit and the engines
  tanker: [
    "...KKKKKKKKKKKK.....",
    "K.LvvvLvvvLvvvLll...",
    "eKLvWvLvWvLvWvLlkkl.",
    "eKLvvvLvvvLvvvLlkkll",
    "eKLvvvLvvvLvvvLlllll",
    "K.LVVVLVVVLVVVLlll..",
    "...KKKKKKKKKKKK.....",
  ],
  sithLord: [
    "...KKK....r",
    "..KkkkR...r",
    "..kykykR..r",
    "..kkkkkR..r",
    ".KkkkkkkR.r",
    "KkkkkkkkkRr",
    "kkkkkkkkkll",
    ".kkkkkkkR..",
    ".kkkkkkkR..",
    "KkkkkkkkkR.",
    "KkkkkkkkkR.",
    "KKKKKKKKKK.",
  ],
  // warnings: a smaller hooded inquisitor, grey rim, orange blade
  sithInquisitor: [
    "..KKK....o",
    ".KkkkK...o",
    ".kykykL..o",
    ".kkkkkL..o",
    "KkkkkkkL.o",
    "kkkkkkkkLo",
    "kkkkkkkkll",
    ".kkkkkkL..",
    ".kkkkkkL..",
    "KkkkkkkkL.",
    "KKKKKKKKK.",
  ],
  solo: [
    "....hhhhh....",
    "...hhhhhhh...",
    "...hsssssh...",
    "...sksssks...",
    "...sssssss...",
    "....sssss....",
    ".....sss.....",
    "...wkkwkkw...",
    "..wwkkwkkww..",
    ".s.wkkwkkw.s.",
    ".s.wkkwkkw.s.",
    "...wkkwkkw...",
    "...CCCCCCCK..",
    "...BBB.BBBK..",
    "...BrB.BrB...",
    "...BrB.BrB...",
    "...BBB.BBB...",
    "...kkk.kkk...",
  ],
  skywalker: [
    "....yyyyy...v",
    "...yyyyyyy..v",
    "...ysssssy..v",
    "...sksssks..v",
    "...sssssss..v",
    "....sssss...v",
    ".....sss....l",
    "...ttttttt.s.",
    "..tttTttttss.",
    ".s.ttTttt....",
    ".s.ttTttt....",
    "...ttTttt....",
    "..tttTtttt...",
    "..tttttttt...",
    "..TTTTTTTT...",
    "...ttt.ttt...",
    "...TTT.TTT...",
    "...ccc.ccc...",
  ],
  chewie: [
    "....chhhc....",
    "...chhhhhc...",
    "..chhhhhhhc..",
    "..chkhhhkhc..",
    "..cchhThhcc..",
    "..cchTkThcc..",
    "..ccchhhccc..",
    ".ccccchcccLc.",
    "chcccccccLlch",
    "chccccccLlcch",
    "cc.ccccLlc.cc",
    "cc.cccLlcc.cc",
    "hc.ccLlccc.ch",
    "CC.cLlcccc.CC",
    "...ccccchcc..",
    "...cch.hcc...",
    "...ccc.ccc...",
    "...ccc.ccc...",
    "...chc.chc...",
    "..CCCC.CCCC..",
  ],
  grogu: [
    "n.........n",
    "nn.nnnnn.nn",
    ".nnnnnnnnn.",
    "..nkknkkn..",
    "..nnnnnnn..",
    "...nnnnn...",
    "..ttttttt..",
    ".ttttttttt.",
    ".ttttttttt.",
    "..ttttttt..",
    "..nn...nn..",
  ],
  antenna: [
    ".e.e.",
    "..e..",
    "..l..",
  ],
  noAntenna: [
    "r...r",
    ".rLr.",
    "..r..",
  ],
} as const;

export type SpriteName = keyof typeof GRIDS;
/**
 * normal; grey = stopped (faction colours kept, washed out); ghost/holo = blue
 * monochrome; crit = a red outline of the sprite's shape, drawn under it.
 */
export type Variant = "normal" | "grey" | "ghost" | "holo" | "crit";

const cache = new Map<string, HTMLCanvasElement>();

function paintGrid(rows: readonly string[]): HTMLCanvasElement {
  const w = Math.max(...rows.map((r) => r.length));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = rows.length;
  const ctx = canvas.getContext("2d")!;
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = PALETTE[row[x]];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
    }
  });
  return canvas;
}

/** A one-cell outline around the opaque cells, on a canvas one cell larger on each side. */
function outline(src: HTMLCanvasElement, color: string): HTMLCanvasElement {
  const { width: w, height: h } = src;
  const solid = src.getContext("2d")!.getImageData(0, 0, w, h).data;
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && solid[(y * w + x) * 4 + 3] > 0;
  const canvas = document.createElement("canvas");
  canvas.width = w + 2;
  canvas.height = h + 2;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = color;
  for (let y = -1; y <= h; y++) {
    for (let x = -1; x <= w; x++) {
      if (at(x, y)) continue;
      if (at(x - 1, y) || at(x + 1, y) || at(x, y - 1) || at(x, y + 1)) ctx.fillRect(x + 1, y + 1, 1, 1);
    }
  }
  return canvas;
}

function render(name: SpriteName, variant: Variant): HTMLCanvasElement {
  const canvas = paintGrid(GRIDS[name]);
  if (variant === "normal") return canvas;
  if (variant === "crit") return outline(canvas, PALETTE.r);
  const ctx = canvas.getContext("2d")!;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const lum = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
    if (variant === "grey") {
      // 70 % desaturated and half transparent: stopped, but still its faction.
      for (let c = 0; c < 3; c++) d[i + c] = d[i + c] * 0.3 + lum * 0.7;
      d[i + 3] = 140;
    } else {
      d[i] = lum * 0.45;
      d[i + 1] = 140 + lum * 0.4;
      d[i + 2] = 255;
      d[i + 3] = variant === "ghost" ? 120 : 210;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export function sprite(name: SpriteName, variant: Variant = "normal"): HTMLCanvasElement {
  const key = `${name}:${variant}`;
  let c = cache.get(key);
  if (!c) {
    c = render(name, variant);
    cache.set(key, c);
  }
  return c;
}

export function spriteSize(name: SpriteName): { w: number; h: number } {
  const rows = GRIDS[name];
  return { w: Math.max(...rows.map((r) => r.length)), h: rows.length };
}

export interface WorldBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Draws a pixel image so that every cell is a whole number of device pixels
 * and its corner sits on a device pixel: crisp at any zoom and DPR (see `fit`). (x, y) is
 * the anchor in world units: bottom-centre or centre; `pad` cells hang outside
 * the anchored box (outlines). Returns the drawn box in world units.
 */
export function drawPixels(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement,
  x: number,
  y: number,
  px: number,
  opts: { anchor?: "bottom" | "center" | "topleft"; flip?: boolean; pad?: number; fit?: number } = {},
): WorldBox {
  const m = ctx.getTransform();
  const scale = Math.hypot(m.a, m.b) || 1;
  // Whole device pixels per cell. Props laid out against other things (`fit`)
  // keep their size instead when rounding would change it by more than `fit`.
  const exact = px * scale;
  let cell = Math.max(1, Math.round(exact));
  if (opts.fit !== undefined && Math.abs(cell - exact) / exact > opts.fit) cell = exact;
  const pad = opts.pad ?? 0;
  const w = img.width * cell;
  const h = img.height * cell;
  const ax = m.a * x + m.c * y + m.e;
  const ay = m.b * x + m.d * y + m.f;
  const left = opts.anchor === "topleft" ? Math.round(ax) : Math.round(ax - w / 2);
  const top =
    opts.anchor === "topleft" ? Math.round(ay)
    : opts.anchor === "center" ? Math.round(ay - h / 2)
    : Math.round(ay - h + pad * cell);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  if (opts.flip) {
    ctx.translate(left + w, top);
    ctx.scale(-1, 1);
    ctx.drawImage(img, 0, 0, w, h);
  } else {
    ctx.drawImage(img, left, top, w, h);
  }
  ctx.restore();
  return { x: (left - m.e) / scale, y: (top - m.f) / scale, w: w / scale, h: h / scale };
}

/** Draws a sprite with its bottom-centre at (x, y), about `px` world units per cell. */
export function drawSprite(
  ctx: CanvasRenderingContext2D,
  name: SpriteName,
  x: number,
  y: number,
  px: number,
  variant: Variant = "normal",
  flip = false,
  fit?: number,
): WorldBox {
  return drawPixels(ctx, sprite(name, variant), x, y, px, { flip, fit, pad: variant === "crit" ? 1 : 0 });
}

/** A canvas painted cell by cell: `paint` returns a colour, or null for transparent. */
export function pixelCanvas(w: number, h: number, paint: (x: number, y: number) => string | null): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = paint(x, y);
      if (!c) continue;
      ctx.fillStyle = c;
      ctx.fillRect(x, y, 1, 1);
    }
  }
  return canvas;
}

export const color = (key: string) => PALETTE[key];

// --- procedural planets ------------------------------------------------------

function hash(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 982451653) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function noise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const s = (t: number) => t * t * (3 - 2 * t);
  const a = hash(xi, yi, seed);
  const b = hash(xi + 1, yi, seed);
  const c = hash(xi, yi + 1, seed);
  const d = hash(xi + 1, yi + 1, seed);
  return a + (b - a) * s(xf) + (c - a) * s(yf) + (a - b - c + d) * s(xf) * s(yf);
}

function fbm(x: number, y: number, seed: number): number {
  let v = 0;
  let amp = 0.5;
  let f = 1;
  for (let i = 0; i < 4; i++) {
    v += amp * noise(x * f, y * f, seed + i);
    amp /= 2;
    f *= 2;
  }
  return v;
}

export type PlanetStyle = "naboo" | "tatooine" | "dead";

const planetCache = new Map<string, HTMLCanvasElement>();

const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/**
 * A planet of `r` cells radius, lit from the top-left by its surface normal,
 * in four shade bands with ordered dithering between them, a cool night side
 * and a one-cell atmosphere rim on the lit limb.
 */
export function planet(style: PlanetStyle, r: number): HTMLCanvasElement {
  const key = `${style}:${r}`;
  const cached = planetCache.get(key);
  if (cached) return cached;
  const size = r * 2 + 2;
  const seed = style === "naboo" ? 7 : style === "tatooine" ? 3 : 11;
  const [lx, ly, lz] = [-0.55, -0.6, 0.58];
  const SHADE = [0.28, 0.55, 0.82, 1.0];
  const RIM = style === "naboo" ? [150, 220, 255] : style === "tatooine" ? [255, 226, 170] : [140, 140, 150];
  const canvas = pixelCanvas(size, size, (x, y) => {
    const dx = x + 0.5 - (r + 1);
    const dy = y + 0.5 - (r + 1);
    const dist = Math.hypot(dx, dy);
    if (dist > r) return null;
    const nx = dx / r;
    const ny = dy / r;
    const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
    const lambert = Math.max(0, nx * lx + ny * ly + nz * lz);
    const t = lambert * 3.2 + (BAYER[y & 3][x & 3] / 16 - 0.5) * 0.7;
    const band = Math.max(0, Math.min(3, Math.round(t)));
    const n = fbm(x / 9, y / 9, seed);
    let col: number[];
    if (style === "naboo") {
      if (n > 0.52) col = n > 0.62 ? [110, 165, 78] : [74, 134, 62];
      else col = n > 0.47 ? [58, 122, 176] : [36, 82, 150];
      if (fbm(x / 8 + 30, y / 3.5, seed + 9) > 0.6) col = [228, 238, 244]; // clouds streak along the latitude
    } else if (style === "tatooine") {
      const stripe = Math.sin(y / 3 + n * 6);
      col = stripe > 0.3 ? [226, 186, 118] : n > 0.55 ? [170, 120, 70] : [202, 156, 94];
    } else {
      col = [96, 96, 108];
    }
    let c = col.map((v) => v * SHADE[band]);
    if (band === 0) c = [c[0] * 0.8, c[1] * 0.85, c[2] * 1.15 + 8];
    if (dist > r - 1.3 && lambert > 0.25) c = RIM;
    return `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`;
  });
  planetCache.set(key, canvas);
  return canvas;
}

export { fbm, hash as cellHash };
