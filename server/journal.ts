// Append-only JSON lines file. Every change is one line at the end; nothing is
// rewritten except a rare compaction (see `oversized`), and
// that goes through a temporary file and a rename, so a crash never leaves a
// half-written file. A torn last line (power cut mid-append) is skipped.

import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class Journal<T> {
  private size = 0;
  /** What the last compaction left. */
  private compacted = 0;
  private path: string;
  private maxBytes: number;

  constructor(path: string, maxBytes: number) {
    this.path = path;
    this.maxBytes = maxBytes;
    this.size = existsSync(path) ? statSync(path).size : 0;
    // names of machines, sites and devices: nobody else's business
    if (this.exists) chmodSync(path, 0o600);
  }

  get exists(): boolean {
    return existsSync(this.path);
  }

  /** Every readable line, oldest first. */
  read(): T[] {
    if (!existsSync(this.path)) return [];
    const out: T[] = [];
    for (const line of readFileSync(this.path, "utf8").split("\n")) {
      if (!line) continue;
      try {
        out.push(JSON.parse(line) as T);
      } catch {
        // torn or damaged line
      }
    }
    return out;
  }

  append(item: T): void {
    const line = `${JSON.stringify(item)}\n`;
    mkdirSync(dirname(this.path), { recursive: true });
    appendFileSync(this.path, line, { mode: 0o600 });
    this.size += Buffer.byteLength(line);
  }

  /** True once compacting is worth it: past `maxBytes`, and twice what the last time could not get rid of. */
  get oversized(): boolean {
    return this.size > this.maxBytes && this.size > 2 * this.compacted;
  }

  /** Replaces the whole file with `items` (oldest first), atomically. */
  compact(items: T[]): void {
    const text = items.map((i) => `${JSON.stringify(i)}\n`).join("");
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, this.path);
    this.size = this.compacted = Buffer.byteLength(text);
  }
}

/** Reads a legacy whole-file JSON array (and renames it out of the way), or null. */
export function takeLegacy<T>(path: string): T[] | null {
  if (!existsSync(path)) return null;
  try {
    const items = JSON.parse(readFileSync(path, "utf8")) as T[];
    renameSync(path, `${path}.migrated`);
    return Array.isArray(items) ? items : null;
  } catch {
    return null;
  }
}
