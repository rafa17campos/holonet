// Which image each container ran the last time it was seen. The metrics only
// say what runs now, so an update is a difference with what is kept here. It is
// in holonet.db, so an update made while holonet was off is noticed too.

import type { Container, HoloEvent } from "../shared/types.ts";
import { db, transaction } from "./db.ts";

const DAY = 86400_000;
/** A container not seen for this long is forgotten. */
const FORGET_MS = 30 * DAY;

export interface SeenImage {
  host: string;
  name: string;
  tag: string;
  image: string;
  seenAt: number;
}
const keyOf = (c: { host: string; name: string }) => `${c.host}/${c.name}`;

/** What changed since `seen`, and the rows to write. A container met for the first time is not an update. */
export function imageChanges(seen: Map<string, SeenImage>, containers: Container[], now: number): { events: HoloEvent[]; rows: SeenImage[] } {
  const events: HoloEvent[] = [];
  const rows: SeenImage[] = [];
  for (const c of containers) {
    if (!c.imageId) continue;
    const old = seen.get(keyOf(c));
    if (old && old.image !== c.imageId) {
      // the same tag twice: the image was rebuilt or pulled again under it
      events.push({ at: now, kind: "container_updated", host: c.host, subject: c.name, detail: old.tag === c.tag ? c.tag : `${old.tag} → ${c.tag}` });
    }
    if (!old || old.image !== c.imageId || old.tag !== c.tag || now - old.seenAt > DAY) rows.push({ host: c.host, name: c.name, tag: c.tag, image: c.imageId, seenAt: now });
  }
  return { events, rows };
}

let known: Map<string, SeenImage> | null = null;

function load(): Map<string, SeenImage> {
  const rows = db().prepare("SELECT host, name, tag, image, seen_at AS seenAt FROM images").all() as unknown as SeenImage[];
  return new Map(rows.map((r) => [keyOf(r), r]));
}

/** Compares with what is on disk, writes the differences and returns the updates found. */
export function noteImages(containers: Container[], now = Date.now()): HoloEvent[] {
  known ??= load();
  const { events, rows } = imageChanges(known, containers, now);
  if (!rows.length) return events;
  transaction((d) => {
    const put = d.prepare("INSERT INTO images (host, name, tag, image, seen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (host, name) DO UPDATE SET tag = excluded.tag, image = excluded.image, seen_at = excluded.seen_at");
    for (const r of rows) put.run(r.host, r.name, r.tag, r.image, r.seenAt);
    d.prepare("DELETE FROM images WHERE seen_at < ?").run(now - FORGET_MS);
  });
  for (const r of rows) known.set(keyOf(r), r);
  for (const [key, r] of known) if (r.seenAt < now - FORGET_MS) known.delete(key);
  return events;
}
