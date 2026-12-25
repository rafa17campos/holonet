// Where each pilot of a room goes: consoles for the ones at work first, then
// the free ones, in as few columns and as large as they fit.

export interface Seat {
  x: number;
  y: number;
  h: number;
}
interface Room {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Heights at scale 1: a console, a free pilot, and the title over the free ones. */
const DESK = 42;
const FREE = 31;
const TITLE = 15;

/**
 * `shown` pilots have a seat; when that is not all of them, the seat after
 * the last one is for saying how many more there are.
 */
export function seats(box: Room, workers: number, free: number, ts: number): { z: number; cols: number; shown: number; seats: Seat[] } {
  const total = workers + free;
  const title = workers && free ? TITLE : 0;
  const maxCols = Math.max(1, Math.floor(box.w / (170 * ts)));
  /** As many as fit at scale z. */
  const place = (z: number, cols: number): Seat[] => {
    const out: Seat[] = [];
    let col = 0;
    let y = 0;
    for (let i = 0; i < total; i++) {
      const h = (i < workers ? DESK : FREE) * z;
      if (i === workers) y += title * z;
      if (y + h > box.h + 0.5) {
        if (++col >= cols) break;
        y = 0;
      }
      out.push({ x: box.x + col * (box.w / cols), y: box.y + y, h });
      y += h;
    }
    return out;
  };
  let z = ts;
  let list: Seat[] = [];
  for (let cols = 1; cols <= maxCols; cols++) {
    for (const f of [1, 0.9, 0.8, 0.7]) {
      z = ts * f;
      list = place(z, cols);
      if (list.length === total) return { z, cols, shown: total, seats: list };
    }
  }
  // a room for one: the count goes under it
  if (list.length === 1) list.push({ ...list[0], y: list[0].y + list[0].h, h: 12 * z });
  return { z, cols: maxCols, shown: list.length - 1, seats: list };
}
