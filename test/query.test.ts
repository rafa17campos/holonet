// What is typed after "/" in the console.

import assert from "node:assert/strict";
import { test } from "node:test";
import { hits, lastWord, matches, parseQuery, plain, type Field } from "../web/src/query.ts";

const columns: Record<string, string> = { host: "host", maquina: "host", cpu: "cpu", state: "state" };
const parse = (q: string) => parseQuery(q, (name) => columns[name] ?? null);
const row = (text: string, fields: Record<string, Field> = {}) => ({ text: plain(text), field: (name: string) => fields[name] ?? null });
const alpha = row("Práctica alpha idle", { host: { text: "alpha", num: null }, cpu: { text: "62%", num: 62 }, state: { text: "idle", num: null } });
const ok = (q: string) => matches(alpha, parse(q));

test("every word must be there, whatever its case and accents", () => {
  assert.ok(ok(""));
  assert.ok(ok("PRACTICA idle"));
  assert.ok(!ok("practica beta"));
  assert.ok(ok('"alpha idle"'));
  assert.ok(!ok('"idle alpha"'));
});

test("a column by its id or by the name it has on screen", () => {
  assert.ok(ok("host:alp"));
  assert.ok(ok("Máquina:alpha"));
  assert.ok(!ok("host:idle"), "the word is in another column");
});

test("a minus sign takes away", () => {
  assert.ok(!ok("-idle"));
  assert.ok(ok("-beta"));
  assert.ok(!ok("-host:alpha"));
});

test("figures compare, and a row without one is neither above nor below", () => {
  assert.ok(ok("cpu>50"));
  assert.ok(ok("cpu>50%"));
  assert.ok(!ok("cpu<50"));
  assert.ok(ok("cpu<62,5"));
  assert.ok(!matches(row("beta", { cpu: { text: "—", num: null } }), parse("cpu<50")));
  assert.ok(!matches(row("beta", { cpu: { text: "—", num: null } }), parse("cpu>0")));
});

test("ages and sizes take their unit", () => {
  const r = row("x", { since: { text: "3 h ago", num: 3 * 3600 }, size: { text: "2 GB", num: 2048 } });
  const has = (q: string) => matches(r, parseQuery(q, (name) => name));
  for (const q of ["since>2h", "since<1d", "since>90min", "size>1.5gb", "size<3000"]) assert.ok(has(q), q);
  for (const q of ["since<2h", "since>1d", "size>2gb"]) assert.ok(!has(q), q);
});

test("half typed conditions do not empty the list", () => {
  for (const q of ["host:", "-", "cpu>", "cpu>x", "cpu>99z", '"']) assert.ok(ok(q), q);
});

test("an address or a link is a word, not a condition on a column", () => {
  const r = row("http://192.0.2.1:8080/ web");
  assert.ok(matches(r, parse("192.0.2.1:8080")));
  assert.ok(matches(r, parse("http://192")));
  assert.ok(!matches(r, parse("http://198")));
});

test("the words are found where they are, also after a letter with an accent", () => {
  assert.deepEqual(hits("Máquina alpha", parse("maq alpha")), [[0, 3], [8, 13]]);
  assert.deepEqual(hits("alpha", parse("-alpha cpu>3")), []);
});

test("the word being typed is the last one", () => {
  assert.deepEqual(lastWord("web host:al"), { before: "web ", word: "host:al" });
  assert.deepEqual(lastWord("we"), { before: "", word: "we" });
  assert.deepEqual(lastWord("web "), { before: "web ", word: "" });
});
