// Pixel art as image URLs for the phone view: a portrait per machine and the
// wide picture at the top of its page. Painted once each.

import type { Place } from "../../shared/types.ts";
import { eyeArt, falconArt, lanIconArt, podArt } from "./art.ts";
import { roomArt, type RoomTheme } from "./rooms.ts";
import { cellHash, fbm, pixelCanvas, planet, sprite, type SpriteName } from "./sprites.ts";

const urls = new Map<string, string>();
function once(key: string, make: () => HTMLCanvasElement): string {
  let url = urls.get(key);
  if (!url) urls.set(key, (url = make().toDataURL()));
  return url;
}

export const spriteUrl = (name: SpriteName): string => once(`s:${name}`, () => sprite(name));

/** Whoever lives in a place of the map; a plain computer for machines with none. */
function figure(place: Place | null): HTMLCanvasElement {
  switch (place) {
    case "base": return sprite("skywalker");
    case "bridge": return sprite("solo");
    case "computer": return terminal();
    case "hangar": return falconArt(true);
    case "copilot": return sprite("chewie");
    case "pod": return grogu();
    case "planet1": return planet("naboo", 22);
    case "planet2": return planet("tatooine", 22);
    default: return lanIconArt("pc", true);
  }
}

/** The red-eyed terminal of the computer room. */
function terminal(): HTMLCanvasElement {
  const eye = eyeArt(2);
  const [w, h] = [eye.width + 4, eye.height + 12];
  const canvas = pixelCanvas(w, h, (x, y) => {
    if (x === 0 || y === 0) return "#6b7482";
    if (x === w - 1 || y === h - 1) return "#22283a";
    if (y > eye.height + 3 && y % 2 === 0 && x > 3 && x < w - 4) return x % 5 === 0 ? "#5cff8a" : "#22283a";
    return "#3a3c4a";
  });
  canvas.getContext("2d")!.drawImage(eye, 2, 2);
  return canvas;
}

function grogu(): HTMLCanvasElement {
  const who = sprite("grogu");
  const pod = podArt(true);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(who.width, pod.width);
  canvas.height = who.height + Math.ceil(pod.height * 0.6);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(who, Math.floor((canvas.width - who.width) / 2), 0);
  ctx.drawImage(pod, Math.floor((canvas.width - pod.width) / 2), canvas.height - pod.height);
  return canvas;
}

const SIDE = 144;
/** Square, for lists: whole-pixel cells wherever they fit. */
export const portraitUrl = (place: Place | null): string =>
  once(`p:${place}`, () => {
    const art = figure(place);
    const fit = SIDE / Math.max(art.width, art.height);
    const k = fit >= 2 ? Math.floor(fit) : fit;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIDE;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    const w = Math.round(art.width * k);
    const h = Math.round(art.height * k);
    ctx.drawImage(art, Math.floor((SIDE - w) / 2), Math.floor((SIDE - h) / 2), w, h);
    return canvas;
  });

const HERO = { w: 220, h: 66 };
const ROOM: Partial<Record<Place, RoomTheme>> = { base: "base", bridge: "bridge", computer: "computer", hangar: "hangar", copilot: "hangar" };

function space(): HTMLCanvasElement {
  return pixelCanvas(HERO.w, HERO.h, (x, y) => {
    const star = cellHash(x, y, 91);
    if (star > 0.993) return star > 0.998 ? "#ffffff" : "#7f93b8";
    const n = fbm(x / 40, y / 22, 17);
    return n > 0.6 ? "#24163f" : n > 0.52 ? "#141333" : n > 0.44 ? "#0b0f24" : "#060814";
  });
}

/** The picture at the top of a machine's page: its room, or space, with it on the right. */
export const heroUrl = (place: Place | null): string =>
  once(`h:${place}`, () => {
    const canvas = document.createElement("canvas");
    canvas.width = HERO.w;
    canvas.height = HERO.h;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = false;
    const theme = place ? ROOM[place] : undefined;
    const lights = [{ x: 330, y: 70, r: 110, color: [90, 150, 210] as [number, number, number] }];
    ctx.drawImage(theme ? roomArt(theme, HERO.w * 2, HERO.h * 2, lights) : space(), 0, 0);
    if (place === "planet1" || place === "planet2") {
      ctx.drawImage(planet(place === "planet1" ? "naboo" : "tatooine", 40), 128, 6);
      return canvas;
    }
    const art = figure(place);
    const k = art.height > 40 ? 0.75 : art.height > 24 ? 1 : 2;
    const [w, h] = [Math.round(art.width * k), Math.round(art.height * k)];
    ctx.drawImage(art, 172 - Math.round(w / 2), HERO.h - h - 4, w, h);
    return canvas;
  });
