// What is typed after "/" in the console: words that must all be there, and
// conditions on a column ("host:alpha", "cpu>50", "-state:idle").

/** Lower case and without accents. */
export const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export interface Term {
  not: boolean;
  /** The column it is about; null = anywhere in the row. */
  field: string | null;
  op: ":" | ">" | "<";
  value: string;
}

export interface Field {
  text: string;
  num: number | null;
}

/** What a row answers to. */
export interface Searchable {
  /** Everything it says, through `plain`. */
  text: string;
  field: (name: string) => Field | null;
}

/** What a figure may carry behind: ages are in seconds and sizes in MB. */
const UNITS: Record<string, number> = { "": 1, "%": 1, s: 1, m: 60, min: 60, h: 3600, d: 86400, mb: 1, gb: 1024 };

/** The number typed in a condition ("50", "62,5%", "2h"), or null while it is not one yet. */
function figure(typed: string): number | null {
  const m = /^(\d+(?:[.,]\d+)?)([a-z%]*)$/.exec(typed);
  return m && m[2] in UNITS ? Number(m[1].replace(",", ".")) * UNITS[m[2]] : null;
}

/** A word, or a quoted phrase, with what may go before it. */
const TOKEN = /(-?)(?:([\p{L}\p{N}_]+)([:<>]))?(?:"([^"]*)"?|(\S*))/gu;

/**
 * `column` turns the name typed for a column into its id, or null when there is
 * no such column: "10.0.0.1:8080" and "https://…" are words like any other.
 */
export function parseQuery(query: string, column: (name: string) => string | null): Term[] {
  const out: Term[] = [];
  for (const m of query.matchAll(TOKEN)) {
    const [all, minus, name, op, quoted, bare] = m;
    if (!all) continue;
    const id = name ? column(plain(name)) : null;
    const value = quoted ?? bare ?? "";
    // half typed ("host:", "-"): it does not empty the list meanwhile
    if (id) {
      if (value) out.push({ not: minus === "-", field: id, op: op as Term["op"], value: plain(value) });
      continue;
    }
    const word = plain(name ? `${name}${op}${value}` : value);
    if (word) out.push({ not: minus === "-", field: null, op: ":", value: word });
  }
  return out;
}

export function matches(row: Searchable, terms: Term[]): boolean {
  return terms.every((term) => {
    let hit: boolean;
    if (!term.field) hit = row.text.includes(term.value);
    else {
      const f = row.field(term.field);
      if (term.op === ":") hit = f !== null && plain(f.text).includes(term.value);
      else {
        const n = figure(term.value);
        // still typing the number
        if (n === null) return true;
        // a row with no figure is neither above nor below
        if (f === null || f.num === null) return false;
        hit = term.op === ">" ? f.num > n : f.num < n;
      }
    }
    return hit !== term.not;
  });
}

/** Where the words of a query are in a text, to light them up: [start, end) pairs. */
export function hits(text: string, terms: Term[]): [number, number][] {
  const words = terms.filter((x) => !x.not && x.op === ":").map((x) => x.value);
  if (!words.length) return [];
  // `plain` may change the length: remember which character each piece came from
  let flat = "";
  const from: number[] = [];
  let at = 0;
  for (const ch of text) {
    const p = plain(ch);
    for (let i = 0; i < p.length; i++) from.push(at);
    flat += p;
    at += ch.length;
  }
  from.push(at);
  return words.flatMap((w) => {
    const found: [number, number][] = [];
    for (let i = flat.indexOf(w); i >= 0; i = flat.indexOf(w, i + w.length)) found.push([from[i], from[i + w.length]]);
    return found;
  });
}

/** The word being typed at the end of a query, and what was before it. */
export function lastWord(query: string): { before: string; word: string } {
  const at = Math.max(query.lastIndexOf(" "), -1) + 1;
  return { before: query.slice(0, at), word: query.slice(at) };
}

/** 0 = starts with it, 1 = has it, 2 = neither; to put the best first. */
export function rank(name: string, typed: string): number {
  const n = plain(name);
  const q = plain(typed);
  return n.startsWith(q) ? 0 : n.includes(q) ? 1 : 2;
}
