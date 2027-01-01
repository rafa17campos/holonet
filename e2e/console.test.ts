// The console (text mode) against a made-up state with one of everything: what
// is in the state has a row, and all of it can be driven from the keyboard.
// Needs the client built and a browser, like browser.test.ts.

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { Container, HoloState } from "../shared/types.ts";
import { close, container, fake, finding, listen, now, push, reset, session } from "./fake.ts";

/**
 * Where the console has each part of the state: a view and the keys its rows
 * must have. A new field of HoloState does not compile until it is said here
 * where to find it; null = not a thing to list.
 */
type Listed = { view: string; keys: string[] }[];
const PLACES: { [K in keyof HoloState]: ((st: HoloState) => Listed) | null } = {
  generatedAt: null,
  settings: null, // its own dialog, the same one from both sides
  hosts: (st) => {
    const all = st.hosts.flatMap((h) => h.containers);
    const keys = (list: Container[]) => list.map((c) => `c:${c.host}/${c.name}`);
    return [
      { view: "machines", keys: st.hosts.map((h) => `h:${h.id}`) },
      { view: "containers", keys: keys(all) },
      { view: "updates", keys: keys(all.filter((c) => c.update)) },
      { view: "cves", keys: keys(all.filter((c) => c.vulns)) },
      { view: "alerts", keys: st.hosts.flatMap((h) => h.alerts).map((a) => `alert:${a.id}`) },
    ];
  },
  sessions: (st) => [{ view: "sessions", keys: st.sessions.map((s) => `s:${s.key}`) }],
  routes: (st) => [{ view: "sites", keys: st.routes.map((r) => `r:${r.url}`) }],
  events: (st) => [{ view: "log", keys: st.events.map((e) => `e:${e.at}:${e.kind}:${e.host}:${e.subject}`) }],
  strayAlerts: (st) => [{ view: "alerts", keys: st.strayAlerts.map((a) => `alert:${a.id}`) }],
  lan: (st) => [{ view: "lan", keys: st.lan.map((d) => `l:${d.mac}`) }],
  health: (st) => [{ view: "health", keys: st.health.map((i) => `health:${i.id}`) }],
  snoozed: (st) => [
    { view: "alerts", keys: st.snoozed.filter((s) => s.kind === "alert").map((s) => `put:${s.key}`) },
    { view: "updates", keys: st.snoozed.filter((s) => s.kind === "update").map((s) => `put:${s.key}`) },
  ],
  pulls: (st) => [{ view: "pulls", keys: st.pulls.map((p) => `pr:${p.url}`) }],
  worktrees: (st) => [{ view: "worktrees", keys: st.worktrees.map((w) => `wt:${w.path}`) }],
  quotas: (st) => [{ view: "quotas", keys: st.quotas.flatMap((q) => (q.limits.length ? q.limits.map((l) => `q:${q.tool}:${l.scope}:${l.hours}`) : [`q:${q.tool}`])) }],
  sources: (st) => [{ view: "sources", keys: Object.keys(st.sources).map((k) => `src:${k}`) }],
};

// --- the page --------------------------------------------------------------------------------

let browser: Browser;
let context: BrowserContext;
let page: Page;
let url: string;
const errors: string[] = [];

before(async () => {
  url = await listen();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  close();
});
afterEach(async () => {
  await context.close();
  const thrown = errors.splice(0);
  assert.equal(thrown.join("\n"), "", "errors in the page");
});
beforeEach(async () => {
  reset();
  context = await browser.newContext({ locale: "en-US", viewport: { width: 1600, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });
  await context.addInitScript(() => {
    if (localStorage.getItem("holonet.view") === null) localStorage.setItem("holonet.view", "text");
    localStorage.setItem("holonet.legendSeen", "1");
  });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.locator(".cx-list [data-i]").first().waitFor();
});

const card = () => page.locator(".panel .detail");
const at = () => page.locator('.cx-list [aria-selected="true"]');
const names = () => page.locator(".cx-list tbody tr td:first-child").allInnerTexts();
const press = async (...keys: string[]) => {
  for (const k of keys) await page.keyboard.press(k);
};
/** A command, as somebody would type it. */
const run = async (text: string) => {
  await press(":");
  await page.keyboard.type(text);
  await press("Enter");
};
const filter = async (text: string) => {
  await press("/");
  await page.keyboard.press("Control+a");
  await page.keyboard.type(text);
  await press("Enter");
};
const inList = () => page.evaluate(() => document.activeElement?.classList.contains("cx-list") ?? false);
const view = () => page.locator(".cx-nav [aria-current]").getAttribute("data-view");
/** The entry of the menu a list is in. */
const entry = (list: string) => (list === "sessions" || list === "quotas" ? "ai" : list);
const rowsOf = (list: string) => page.locator(`.cx-list [data-list="${list}"] tbody tr`);
const said = (text: string | RegExp) => page.locator(".cx-msg.flash", { hasText: text }).waitFor();

test("everything in the state has its row in the console", async () => {
  for (const [field, places] of Object.entries(PLACES) as [string, ((st: HoloState) => Listed) | null][]) {
    for (const { view: id, keys } of places ? places(fake.state) : []) {
      assert.ok(keys.length, `the made-up state has no ${field} for ${id}`);
      await run(id);
      assert.equal(await view(), entry(id));
      const list = entry(id) === id ? "" : `[data-list="${id}"] `; // one of two: in its own
      const shown = await page.locator(`.cx-list ${list}[data-i]`).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.key));
      for (const key of keys) assert.ok(shown.includes(key), `${field}: ${key} is not in ${id}: ${shown.join(", ")}`);
    }
  }
});

test("the card of every row opens, and is the one of the map where there is one", async () => {
  for (const id of ["sessions", "containers", "machines", "alerts", "cves", "updates", "sites", "lan", "log", "health", "pulls", "worktrees", "quotas", "sources"]) {
    await run(id);
    await press("g", "Enter");
    const rows = await page.locator(".cx-list [data-i]").count();
    for (let i = 0; i < rows; i++) {
      await page.locator(`#cx-r${i}`).click();
      assert.ok((await card().locator("h2").first().innerText()).trim(), `${id}, row ${i}: a card without a title`);
    }
    await press("Escape");
    assert.equal(await card().isVisible(), false);
  }
  await run("containers web");
  await press("Enter");
  await card().getByText(finding.id).waitFor(); // it comes a moment later
  const here = await card().innerHTML();
  await press("m");
  await page.locator(".btn.view", { hasText: "Console" }).waitFor();
  await page.keyboard.press("Control+k");
  await page.locator(".search input").fill("web");
  await page.locator(".search [role=option]", { hasText: "alpha" }).first().click();
  await card().getByText(finding.id).waitFor();
  assert.equal(await card().innerHTML(), here, "the same card on both sides");
});

test("the overview says what needs doing, one by one", async () => {
  const lines = (await page.locator(".cx-box.b-now .cx-line").allInnerTexts()).join("\n");
  for (const what of [/task s1.*may I delete it/s, /gamma/, /gone\.example\.com/, /Alert stray/, /Alert disk/, /cron/, /web.*Update to 2\.0/s, /nightly/, /alpha.*9 d/s, /app #7/, /Claude · 5 h: 92% used/, /5\.9 GB/, /192\.0\.2\.12/, /GitHub/]) assert.match(lines, what);
  assert.doesNotMatch(lines, /Alert note|Alert soon|Alert later|cache/, "what does not press is in its own view");
  // a line with nothing behind it on the map leads to its view
  await page.locator(".b-now .cx-line", { hasText: "5.9 GB" }).click();
  assert.equal(await view(), "worktrees");
});

test("moving: rows, ends, views by number and by the sides, and back", async () => {
  await press("2");
  assert.equal(await view(), "ai");
  assert.match(await at().innerText(), /task s1/, "the quotas are to be seen; who waits is the first of the sessions");
  await press("j", "ArrowDown");
  assert.match(await at().innerText(), /task s3/);
  await press("G");
  assert.match(await at().innerText(), /task s5/);
  await press("j");
  assert.match(await at().innerText(), /task s5/, "it does not go round");
  await press("g", "k");
  assert.match(await at().innerText(), /Claude\s+5 h/, "one cursor for both lists");
  await press("l");
  assert.equal(await view(), "containers");
  await press("ArrowLeft", "h");
  assert.equal(await view(), "home");
  await press("Escape", "Escape");
  assert.equal(await view(), "containers", "back the way it came");
  await press("0");
  assert.equal(await view(), "log");
  // the place in each view is kept, also when loading again
  await press("2", "G", "3", "2");
  assert.match(await at().innerText(), /task s5/);
  await page.reload();
  await page.locator(".cx-list tbody tr").first().waitFor();
  assert.equal(await view(), "ai");
});

/** The first row of each of the two lists of the AI tools. */
const firsts = async () => [await rowsOf("quotas").first().innerText(), await rowsOf("sessions").first().innerText()].join("\n");
const sorted = () => page.locator("th[aria-sort]").evaluateAll((els) => els.map((e) => `${e.closest("table")!.dataset.list} ${(e as HTMLElement).dataset.sort} ${e.getAttribute("aria-sort")}`));

test("the AI tools: quotas over sessions, each list with its name, its count and its place", async () => {
  await press("2");
  assert.deepEqual(await page.locator(".cx-part h3").allInnerTexts().then((x) => x.map((s) => s.toLowerCase().replace(/\s+/g, " "))), ["quota used 3", "sessions 1/5"]);
  assert.match(await page.locator('.cx-nav [data-view="ai"]').innerText(), /AI\s*2$/, "who waits and what runs out");
  assert.equal(await page.locator('.cx-nav [data-view="ai"] b').getAttribute("class"), "cx-gold");
  for (const list of ["quotas", "sessions"]) {
    const names = await page.locator(`[data-list="${list}"] [role=rowgroup]`).evaluateAll((els) => els.map((e) => document.getElementById(e.getAttribute("aria-labelledby")!)?.textContent));
    assert.deepEqual(names, list === "quotas" ? ["Quota used", "Quota used"] : ["Sessions", "Sessions"]);
  }
  await run("quotas");
  assert.match(await at().innerText(), /Claude\s+5 h/);
  await press("Enter");
  for (const what of ["5 h", "92%"]) await card().getByText(what).first().waitFor();
  await press("Escape", "j", "3", "2");
  assert.match(await at().innerText(), /Claude\s+week/, "the place is kept");
  // the entry itself is for the sessions, the first time and the next ones
  for (let i = 0; i < 2; i++) {
    await run("ai");
    assert.match(await at().innerText(), /task s1/);
  }
  await run("a");
  assert.equal(await view(), "alerts", "one letter is still for them");
  // with two tools to choose from, the list says which
  push((st) => void (st.quotas[1] = { ...st.quotas[0], tool: "codex", limits: [{ scope: null, hours: 168, left: 0.9, resetsAt: now + 86400_000 }] }));
  await press("2");
  await page.locator(".cx-part h3", { hasText: "⛽" }).waitFor();
  assert.match(await page.locator('[data-part="quotas"] h3').innerText(), /Codex/);
  // from when each had its own entry
  await page.evaluate(() => localStorage.setItem("holonet.console", JSON.stringify({ view: "quotas" })));
  await page.reload();
  await page.locator('.cx-nav [data-view="ai"][aria-current]').waitFor();
});

test("the AI tools: each list is sorted on its own", async () => {
  await press("2");
  assert.match(await firsts(), /92%[\s\S]*task s1/);
  await run("sort used");
  assert.match(await firsts(), /40%[\s\S]*task s1/, "the list that has the column");
  assert.match(await at().innerText(), /task s1/, "the cursor stays");
  await press("S");
  assert.deepEqual(await sorted(), ["quotas used descending"], "the other way round, the last one sorted");
  await press("S", "s");
  assert.deepEqual(await sorted(), ["quotas used ascending", "sessions state ascending"]);
  await press("s", "S");
  assert.deepEqual(await sorted(), ["quotas used ascending", "sessions name descending"]);
  assert.match(await firsts(), /40%[\s\S]*task s5/);
  await page.locator('[data-list="sessions"] th[data-sort=name]').click();
  assert.match(await firsts(), /40%[\s\S]*task s1/, "back to its own order, and only the one clicked");
  assert.deepEqual(await sorted(), ["quotas used ascending"]);
});

test("the AI tools: the filter is for both, and taking it away leaves the cursor on its row", async () => {
  await press("2", "j", "/");
  await press("Escape");
  assert.match(await at().innerText(), /task s2/, "nothing was typed");
  await filter("s3");
  await press("Escape");
  assert.match(await at().innerText(), /task s3/);
  await filter("s4");
  await page.locator("[data-clear]").click();
  assert.match(await at().innerText(), /task s4/);
  await filter("no such thing");
  await press("Escape");
  assert.match(await at().innerText(), /task s1/, "without a row, where it starts");
  // both have a 5: the list one is in goes first
  await filter("5");
  assert.ok(await rowsOf("quotas").count());
  assert.match(await at().innerText(), /task s2/);
  // with a card open, it is not changed for that of another row
  await press("Enter");
  await card().locator("h2", { hasText: "task s2" }).waitFor();
  await press("/", "Escape");
  await page.waitForTimeout(200); // the card follows the cursor a moment later
  assert.match(await card().locator("h2").first().innerText(), /task s2/);
  assert.match(await at().innerText(), /task s2/);
  await press("Escape");
  // what is asked of a column leaves out the list without it
  await filter("-state:ended");
  assert.deepEqual([await rowsOf("quotas").count(), await rowsOf("sessions").count()], [0, 4]);
  await filter("used>50");
  assert.deepEqual([await rowsOf("quotas").count(), await rowsOf("sessions").count()], [1, 0]);
  await press("Escape", "/");
  const offered = (await page.locator(".cx-suggest li b").allInnerTexts()).map((x) => x.trim());
  for (const column of ["order:", "read:", "used:"]) assert.ok(offered.includes(column), `${column} is not offered`);
});

test("the AI tools: a list with nothing says so, and is waited for", async () => {
  const titles = () => page.locator(".cx-part h3").count();
  const sessions = fake.state.sessions;
  push((st) => void (st.sessions = []));
  await page.locator(".cx-box.b-sessions").waitFor({ state: "detached" });
  await press("2");
  await page.locator('[data-part="sessions"] .cx-none').waitFor();
  assert.match(await at().innerText(), /Claude/);
  push((st) => void (st.sessions = sessions));
  await page.locator('.cx-list [aria-selected="true"]', { hasText: "task s1" }).waitFor();
  // not once the cursor has been moved
  push((st) => void (st.sessions = []));
  await page.locator(".cx-none").waitFor();
  await press("g");
  push((st) => void (st.sessions = sessions));
  await rowsOf("sessions").first().waitFor();
  assert.match(await at().innerText(), /Claude/);
  // no quotas: said when they are set up, and when they are asked for by their name
  push((st) => void ((st.quotas = []), (st.sources.quotas.off = false)));
  await page.locator('[data-part="quotas"] .cx-none').waitFor();
  push((st) => void (st.sources.quotas.off = true));
  await page.waitForFunction(() => !document.querySelector(".cx-part"));
  assert.equal(await titles(), 0);
  await run("quotas");
  await said("Quota used: not set up");
  assert.equal(await view(), "ai");
});

test("the AI tools: in a small window, the list asked for is in sight with its title", async () => {
  push((st) => {
    for (let i = 10; i < 40; i++) st.sessions.push(session(`s${i}`, "idle"));
  });
  await page.setViewportSize({ width: 1600, height: 420 });
  const inSight = (sel: string) => page.locator(sel).first().evaluate((el) => {
    const [a, b] = [el.getBoundingClientRect(), document.querySelector(".cx-list")!.getBoundingClientRect()];
    return a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
  });
  await run("sessions");
  assert.ok(await inSight('[data-part="sessions"] h3'));
  assert.ok(await inSight('[data-list="sessions"] tbody tr:nth-child(3)'), "more than the first one");
  await press("G");
  assert.equal(await inSight('[data-part="sessions"] h3'), false);
  await press("g");
  assert.ok(await inSight('[data-part="quotas"] h3'));
  await press("j", "j", "j", "j", "G");
  for (let i = 0; i < 34; i++) await press("k");
  assert.match(await at().innerText(), /task s1/);
  assert.ok(await inSight('[data-part="sessions"] h3'), "also on the way up");
  // sorting the other list does not go back to the cursor
  await press("g");
  await page.locator(".cx-list").evaluate((el) => (el.scrollTop = 200));
  // not with click(), which may scroll by itself
  await page.locator('[data-list="sessions"] th[data-sort=name]').dispatchEvent("click");
  assert.deepEqual(await sorted(), ["sessions name ascending"]);
  assert.equal(await page.locator(".cx-list").evaluate((el) => el.scrollTop), 200);
});

test("filtering: words, columns, figures, and Esc to take it away", async () => {
  await press("3", "/");
  await page.keyboard.type("we");
  assert.deepEqual(await names().then((x) => x.map((n) => n.split("\n")[0].trim())), ["web", "web"], "while typing");
  await page.keyboard.type("b host:al");
  assert.equal(await page.locator(".cx-suggest li").first().innerText().then((x) => x.replace(/\s+/g, " ")), "alpha 4", "the values of the column");
  await press("Tab");
  assert.equal(await page.locator(".cx-prompt input").inputValue(), "web host:alpha ");
  await press("Enter");
  assert.ok(await inList());
  assert.match(await page.locator(".cx-count").innerText(), /1\/1 of 5/);
  await press("Escape");
  assert.equal(await page.locator(".cx-list tbody tr").count(), 5);

  await press("4");
  await filter("cpu>50");
  assert.equal((await names()).join().trim(), "alpha");
  await press("2");
  await filter("-state:ended since<1h");
  assert.equal(await page.locator(".cx-list tbody tr").count(), 4);
  await filter("no such thing");
  await page.locator(".cx-empty", { hasText: "Esc" }).waitFor();
  await press("Escape");
  assert.equal(await rowsOf("sessions").count(), 5);
  // each view has its own
  await filter("s3");
  await press("3");
  assert.equal(await page.locator(".cx-list tbody tr").count(), 5);
  await press("2");
  assert.equal(await page.locator(".cx-list tbody tr").count(), 1);
});

test("the prompt: anything by its name, a view with a filter, what was typed before, and what does not exist", async () => {
  await page.keyboard.press("Control+k");
  await page.keyboard.type("print");
  await press("Enter");
  assert.equal(await view(), "lan");
  await card().locator("h2", { hasText: "printer" }).waitFor();
  // no other name of a view gets in the way of what is called like that
  push((st) => st.hosts[1].containers.push(container("beta", "grafana")));
  await press("3");
  await page.locator('.cx-list [data-key="c:beta/grafana"]').waitFor();
  await run("grafana");
  await card().locator("h2", { hasText: "grafana" }).waitFor();
  await run("containers db");
  assert.equal(await view(), "containers");
  assert.equal((await names()).join().trim(), "db");
  await card().locator("h2", { hasText: "db" }).waitFor(); // the card came along
  await press("Escape", ":", "ArrowUp");
  const input = page.locator(".cx-prompt input");
  assert.equal(await input.inputValue(), "containers db");
  await press("ArrowUp", "ArrowUp");
  assert.equal(await input.inputValue(), "print");
  await press("ArrowDown", "ArrowDown", "ArrowDown");
  assert.equal(await input.inputValue(), "");
  await page.keyboard.type("zzzz");
  await press("Enter");
  await said("zzzz");
  await press("Escape");
  assert.ok(await inList());

  await run("sort name desc");
  await run("theme amber");
  assert.equal(await page.evaluate(() => document.body.dataset.cxTheme), "amber");
  await run("crt");
  await page.reload();
  await page.locator(".cx-list tbody tr").first().waitFor();
  assert.deepEqual(await page.evaluate(() => [document.body.dataset.cxTheme, document.body.classList.contains("cx-crt")]), ["amber", false], "remembered");
});

test("nothing looks like a place to write until it is one", async () => {
  const input = page.locator(".cx-prompt input");
  const idle = page.locator(".cx-idle", { hasText: "letters are shortcuts" });
  await idle.waitFor();
  assert.equal(await idle.innerText(), "press : or click here to type; letters are shortcuts");
  assert.ok(await input.isHidden());
  await idle.click();
  await page.keyboard.type("holo");
  // as slow as a real one: the field would close while the button is down
  await page.locator(".cx-ps").click({ delay: 50 });
  await page.keyboard.type("net");
  assert.equal(await input.inputValue(), "holonet", "all of it is text, none of it a key");
  assert.ok(await idle.isHidden());
  await press("Escape");
  await idle.waitFor();
  assert.ok(await inList());
});

test("in a small window, what is said fits in the line of the prompt", async () => {
  await page.setViewportSize({ width: 830, height: 800 });
  const height = () => page.locator(".cx-prompt").evaluate((el) => el.clientHeight);
  const before = await height();
  await run("lang"); // the longer of the two
  await page.locator(".cx-idle", { hasText: "las letras son atajos" }).waitFor();
  await press("2", "M");
  const warning = page.locator(".cx-msg.flash.warn", { hasText: "fusionar" });
  await warning.waitFor();
  assert.equal(await height(), before);
  assert.ok(await warning.evaluate((el) => el.scrollWidth <= el.clientWidth), "whole");
});

test("the search of the map leads to what has no card: its row, in its tab", async () => {
  await press("m");
  const find = async (words: string) => {
    await page.keyboard.press("Control+k");
    await page.locator(".search input").fill(words);
  };
  await page.setViewportSize({ width: 1600, height: 420 }); // the lists do not fit
  // the tab, and the row that must be in sight: folded, filtered out or further down
  for (const [words, tab, key] of [
    ["app-tidy", "systems", "wt:/work/app-tidy"],
    ["#7", "fleet", "pr:https://github.com/acme/app/pull/7"],
    ["nightly", "systems", "health:b1"],
    ["example.com cert", "systems", "health:c1"],
    ["alert soon", "threats", "alert:soon"],
    ["alert stray", "threats", "alert:stray"],
    ["alert later", "threats", "put:alert:later"],
    ["log task s3", "log", `e:${fake.state.events[0].at}:session_done:alpha:task s3`],
  ]) {
    await find(words);
    await page.locator(".search [role=option]").first().click();
    await page.locator(`.tabs [data-tab="${tab}"][aria-selected="true"]`).waitFor();
    const row = page.locator(`.panel .body [data-key="${key}"]`);
    await row.waitFor();
    const [box, list] = [(await row.boundingBox())!, (await page.locator(".panel .body").boundingBox())!];
    assert.ok(box.y >= list.y - 1 && box.y + box.height <= list.y + list.height + 1, `${words}: out of sight`);
    assert.equal(await row.evaluate((el) => el.getAnimations().length), 1, `${words}: not lit up`);
  }
  await find("401");
  await page.locator(".search [role=option]", { hasText: "GitHub" }).click();
  await page.locator(".panel .body .notice.bad", { hasText: "HTTP 401" }).waitFor();
  // one that is not set up has nothing to show
  await find("not set up");
  await page.locator(".search .none").waitFor();
  await press("Escape");
  // and the console has them after ":"
  await page.click(".btn.view");
  await run("nightly");
  assert.equal(await view(), "health");
  assert.match(await at().innerText(), /nightly/);
});

test("sorting: by column, the other way round, and back to its own order", async () => {
  await press("4");
  const machines = async () => (await names()).map((x) => x.trim());
  await run("sort cpu");
  assert.deepEqual(await machines(), ["beta", "alpha", "gamma"], "what has no figure goes last");
  await press("S");
  assert.deepEqual(await machines(), ["alpha", "beta", "gamma"]);
  await page.locator("th[data-sort=name]").click();
  assert.deepEqual(await machines(), ["alpha", "beta", "gamma"]);
  await page.locator("th[data-sort=name]").click();
  assert.deepEqual(await machines(), ["gamma", "beta", "alpha"]);
  await page.locator("th[data-sort=name]").click();
  assert.equal(await page.locator("th[aria-sort]").count(), 0);
});

test("the card: it follows the cursor, the keyboard goes in and out, and Esc undoes one thing at a time", async () => {
  await press("3");
  await filter("host:alpha");
  await press("Enter");
  const first = await card().locator("h2").first().innerText();
  await press("j");
  await page.waitForFunction((was) => document.querySelector(".panel .detail h2")?.textContent?.trim() !== was.trim(), first);
  assert.ok(await inList());
  await press("Enter");
  assert.ok(await page.evaluate(() => !!document.activeElement?.closest(".panel .detail")), "a second Enter goes in");
  await press("Escape");
  assert.ok(await inList());
  assert.ok(await card().isVisible());
  await press("Escape");
  assert.equal(await card().isVisible(), false);
  assert.equal(await page.locator(".cx-filter").count(), 1, "the filter is still there");
  await press("Escape");
  assert.equal(await page.locator(".cx-filter").count(), 0);
  assert.equal(await view(), "containers");
  await press("Escape");
  assert.equal(await view(), "home");
  // closed with the mouse, the keyboard is still in the list
  await press("3", "Enter");
  await card().locator(".close").click();
  assert.ok(await inList());
});

test("new data moves neither the cursor nor the keyboard, and what goes away is not left under it", async () => {
  await press("2", "j", "Enter");
  await card().locator("h2", { hasText: "task s2" }).waitFor();
  await press("Enter");
  const focused = () => page.evaluate(() => document.activeElement?.outerHTML);
  const was = await focused();
  push((st) => {
    st.sessions.unshift(session("s0", "waiting", { stateSince: now }));
    st.sessions.find((s) => s.key === "s2")!.lastPrompt = "another order";
  });
  await card().getByText("another order").first().waitFor();
  assert.equal(await focused(), was, "in the card");
  assert.match(await at().innerText(), /task s2/, "the cursor goes with its row");
  await press("Escape");
  push((st) => (st.sessions = st.sessions.filter((s) => s.key !== "s2")));
  await page.locator(".cx-list tbody tr", { hasText: "task s2" }).waitFor({ state: "detached" });
  assert.equal(await at().count(), 1);
  assert.ok(await inList());
});

test("what can be done with a row: open, copy, put off, bring back, hand to Claude, mark a CVE", async () => {
  await context.route("https://claude.ai/**", (r) => r.fulfill({ body: "ok" }));
  await press("2");
  const [opened] = await Promise.all([context.waitForEvent("page"), press("o")]);
  assert.equal(opened.url(), "https://claude.ai/code/s1");
  await opened.close();
  await page.bringToFront();
  await press("y");
  await said("claude --resume id-s1");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "claude --resume id-s1");
  await press("e");
  await page.locator(".cx-msg.flash.warn").waitFor();

  await run("alerts disk");
  await press("z");
  const dialog = page.locator(".legend.jobs-dlg:not([hidden])");
  await dialog.locator("select").selectOption("1d");
  await press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await view(), "alerts", "that Esc was for the dialog");
  await press("z");
  await dialog.locator("[data-save]").click();
  await dialog.waitFor({ state: "hidden" });
  await run("alerts later");
  await press("z");
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>(".cx-list .on [data-wake]")?.disabled);
  assert.deepEqual(fake.written.map((w) => [w.method, w.url, (w.body as { key: string }).key]), [["POST", "/api/snooze", "alert:disk"], ["DELETE", "/api/snooze", "alert:later"]]);

  await run("pulls later");
  await press("M");
  await page.locator(".cx-msg.flash.warn").waitFor();

  await run("alerts disk");
  await press("t");
  await dialog.locator("[data-launch]").waitFor();
  await press("Escape");
  await press("Escape", "Escape");
  await run("cves web");
  await press("x");
  await page.waitForFunction(() => (document.activeElement as HTMLElement).dataset.vexOpen !== undefined);
});

test("a half-written form keeps its place unless told otherwise", async () => {
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (d) => (asked.push(d.message()), answer ? d.accept() : d.dismiss()));
  await press("9");
  await filter("192.0.2.12");
  await press("Enter", "e");
  const field = card().locator('[data-path$="|name"]');
  await field.fill("Laptop");
  await page.locator('.cx-nav [data-view="log"]').click();
  assert.equal(await view(), "lan");
  assert.equal(await field.inputValue(), "Laptop");
  answer = true;
  await page.locator('.cx-nav [data-view="log"]').click();
  assert.equal(await view(), "log");
  assert.equal(asked.length, 2);
  // typing in a field is not giving orders to the console
  await press("9", "Enter", "e");
  await field.fill("");
  await field.pressSequentially("j2m/:?");
  assert.equal(await field.inputValue(), "j2m/:?");
  assert.equal(await view(), "lan");
});

test("the header leads to the console, and its dialogs open and close from the keyboard", async () => {
  const go = async (chip: string, to: string) => {
    await page.locator(".strip .chip", { hasText: chip }).click();
    assert.equal(await view(), to, chip);
    assert.equal(await page.locator("body.textmode").count(), 1);
  };
  await go("1 stopped", "containers");
  await go("with a CVE", "cves");
  await go("92% used", "ai");
  assert.match(await at().innerText(), /Claude\s+5 h/);
  await go("5.9 GB", "worktrees");
  await go("GitHub", "sources");
  await go("needs you: task s1", "ai");
  await card().locator("h2", { hasText: "task s1" }).waitFor();
  await press("Escape", "?");
  const help = page.locator(".cx-help-card");
  await help.waitFor();
  await press("j", "Escape");
  await help.waitFor({ state: "hidden" });
  assert.match(await at().innerText(), /task s1/, "keys are for the dialog while it is open");
  assert.ok(await inList());
  await run("settings");
  await page.locator(".settings-dlg:not([hidden])").waitFor();
  await press("Escape");
  await page.locator(".settings-dlg").waitFor({ state: "hidden" });
  await run("lang");
  await page.locator(".cx-head h2", { hasText: "IA" }).waitFor();
  await run("contenedores db");
  assert.equal(await view(), "containers");
  await run("mapa");
  await page.locator(".cx").waitFor({ state: "hidden" });
  assert.ok(await page.locator("#map").isVisible());
});

test("nothing is cut off sideways, with the card and without it, down to a small window", async () => {
  const wide: string[] = [];
  for (const width of [1920, 1366, 1100, 900]) {
    await page.setViewportSize({ width, height: 768 });
    for (const id of ["home", "sessions", "containers", "machines", "alerts", "cves", "updates", "sites", "lan", "log", "health", "pulls", "worktrees", "quotas", "sources"]) {
      await run(id);
      for (const open of [false, true]) {
        if (open) await press(...(id === "quotas" ? [] : ["G"]), "Enter"); // the last one there is a session
        const over = await page.locator(".cx-list").evaluate((el) => el.scrollWidth - el.clientWidth);
        if (over > 0) wide.push(`${id} at ${width}${open ? " with the card" : ""}: ${over} px`);
        if (open && (await card().isVisible())) await press("Escape", "Escape");
      }
    }
  }
  assert.deepEqual(wide, []);
});

test("a disk with no data is not a steady one, and an old forecast says from when it is", async () => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await run("machines");
  const notes = (id: string) => page.locator(`.cx-list [data-key="h:${id}"]`);
  await notes("alpha").filter({ hasText: /disk full in ~9 days \(\/\) · data from 3h ago/ }).waitFor();
  await notes("beta").filter({ hasText: "no data to tell whether it fills up" }).waitFor();
});

test("a pull request is merged with a passkey for the commit on screen", async () => {
  const asked: { url: string; body: { pull: unknown; for?: string; proof?: unknown } }[] = [];
  let answer: [number, object] = [502, { error: "gh: refusing to allow it without `workflow` scope" }];
  await page.route("**/api/passkey/confirm/options", (r) => (asked.push({ url: "confirm", body: r.request().postDataJSON() }), r.fulfill({ json: { challenge: "AAAA", rpId: "localhost", allow: [] } })));
  await page.route("**/api/merge", (r) => (asked.push({ url: "merge", body: r.request().postDataJSON() }), r.fulfill({ status: answer[0], json: answer[1] })));
  await page.evaluate(() => {
    const b = new Uint8Array([1]).buffer;
    navigator.credentials.get = async () => ({ rawId: b, response: { clientDataJSON: b, authenticatorData: b, signature: b } }) as never;
  });
  const pull = { repo: "acme/app", number: 7, head: "7".repeat(40), base: "main", deleteBranch: false };
  const dialog = page.locator(".legend.jobs-dlg:not([hidden])");
  await run("pulls tidy");
  await press("M");
  assert.match(await dialog.innerText(), /Tidy up[\s\S]*Author: alice[\s\S]*acme\/app #7[\s\S]*main[\s\S]*also deploys/);
  assert.ok(await dialog.locator("[name=branch]").isChecked(), "deleted unless told otherwise");
  await dialog.locator("[name=branch]").uncheck();
  assert.equal(asked.length, 0, "nothing before the yes");
  await dialog.locator("[data-go]").click();
  await dialog.locator(".f-status.bad", { hasText: "without `workflow` scope" }).waitFor();
  answer = [200, { merged: true, branch: "kept" }];
  await dialog.locator("[data-go]").click();
  await dialog.getByText("The branch stays, as you asked.").waitFor();
  assert.equal(await dialog.locator("[data-go]").count(), 0);
  assert.deepEqual(asked.slice(2).map((a) => [a.url, a.body.for, a.body.pull, a.body.proof]), [["confirm", "merge", pull, undefined], ["merge", undefined, pull, { id: "AQ", clientData: "AQ", authData: "AQ", signature: "AQ" }]]);
  await press("Escape");
  await dialog.waitFor({ state: "hidden" });
  // a fresh dialog deletes it again unless told otherwise, and where GitHub does it there is nothing to choose
  asked.length = 0;
  await press("M");
  await dialog.locator("[data-go]").click();
  await dialog.getByText("Merged.").waitFor();
  assert.deepEqual(asked.map((a) => a.body.pull), [{ ...pull, deleteBranch: true }, { ...pull, deleteBranch: true }]);
  await press("Escape");
  // nobody could say how it went: it says so, and follows it until somebody can
  let state: object = { state: "checking", branch: null, error: null };
  await page.route("**/api/merge?id=5", (r) => r.fulfill({ json: state }));
  answer = [202, { checking: 5 }];
  await press("M");
  await dialog.locator("[data-go]").click();
  await dialog.getByText("Not known yet whether it was merged").waitFor();
  assert.ok(await dialog.locator("[data-go]").isDisabled());
  assert.equal(await dialog.locator(".f-status.bad").count(), 0, "not known is not failed");
  state = { state: "merged", branch: "unknown", error: null };
  await dialog.getByText("It is not known whether the branch was deleted").waitFor();
  await press("Escape");
  push((st) => void Object.assign(st.pulls[0], { autoDelete: true, merge: "merges", base: "next" }));
  await page.waitForFunction(() => document.querySelector(".cx-list [data-merge]")?.getAttribute("data-merge")?.includes('"next"'));
  await press("M");
  assert.match(await dialog.innerText(), /next[\s\S]*GitHub deletes the branch/);
  assert.equal(await dialog.locator("[name=branch], .warn-text").count(), 0);
  await press("Escape");
  push((st) => void (st.pulls[0].merge = null));
  await page.waitForFunction(() => !document.querySelector(".cx-list [data-merge]"));
  // one that anybody may have written says so, in the narrowest list and before the yes
  push((st) => void Object.assign(st.pulls[0], { merge: "merges", fork: true, author: "mallory" }));
  await page.setViewportSize({ width: 830, height: 700 });
  await page.locator('.cx-list [data-key^="pr:"]', { hasText: "mallory · from a fork" }).waitFor();
  await press("M");
  assert.match(await dialog.innerText(), /mallory · from a fork[\s\S]*Read the changes first/);
  await press("Escape");
  await page.unrouteAll();
});

test("a merge not known yet says so on its row, keeps nobody from another, and is not asked about for ever", async () => {
  let status = 200;
  let looks = 0;
  await page.route("**/api/passkey/confirm/options", (r) => r.fulfill({ json: { challenge: "AQ", rpId: "localhost", allow: [] } }));
  await page.route("**/api/merge", (r) => r.fulfill({ status: 202, json: { checking: 6 } }));
  await page.route("**/api/merge?id=6", (r) => (looks++, r.fulfill({ status, json: { state: "checking", branch: null, error: null } })));
  await page.evaluate(() => {
    const b = new Uint8Array([1]).buffer;
    navigator.credentials.get = async () => ({ rawId: b, response: { clientDataJSON: b, authenticatorData: b, signature: b } }) as never;
  });
  const dialog = page.locator(".legend.jobs-dlg:not([hidden])");
  const row = (title: string) => page.locator('.cx-list [data-key^="pr:"]', { hasText: title });
  push((st) => void Object.assign(st.pulls[1], { draft: false, checks: "ok", fork: false }));
  await run("pulls");
  await row("Later").locator("[data-merge]").waitFor({ state: "attached" });
  const ask = async () => {
    await run("pulls tidy");
    await press("M");
    await dialog.locator("[data-go]").click();
  };
  await ask();
  await dialog.getByText("Not known yet whether it was merged").waitFor();
  await press("Escape");
  await run("pulls later");
  await press("M");
  assert.match(await dialog.innerText(), /acme\/lib #9/);
  assert.ok(await dialog.locator("[data-go]").isEnabled());
  await press("Escape");
  status = 404;
  await ask();
  await dialog.locator(".f-status.bad", { hasText: "Nobody could say whether it was merged" }).waitFor();
  const before = looks;
  await page.waitForTimeout(3500);
  assert.equal(looks, before, "it is not asked again");
  await press("Escape");
  await run("pulls tidy");
  push((st) => void (st.pulls[0].merging = true));
  await row("Tidy up").filter({ hasText: "merge asked for, checking how it went" }).waitFor();
  assert.equal(await row("Tidy up").locator("[data-merge]").count(), 0);
  await page.unrouteAll();
});

test("a task nobody could say the end of is told apart from one that failed", async () => {
  const job = { id: 4, at: now, user: "alice", kind: "alert", subject: "alpha", status: "checking", state: null, url: null, error: "timeout" };
  await page.route("**/api/jobs", (r) => r.fulfill({ json: { jobs: [job], passkey: { address: "localhost", usable: true, elsewhere: [] }, ready: true } }));
  const dialog = page.locator(".legend.jobs-dlg:not([hidden])");
  await run("alerts disk");
  await press("t");
  await dialog.getByText("not known yet, checking").waitFor();
  assert.equal(await dialog.locator(".bad-text, [data-launch]").count(), 0, "neither failed nor to be asked for again");
  job.status = "unknown";
  await dialog.locator(".bad-text", { hasText: "nobody could say whether it opened" }).waitFor({ timeout: 8000 });
  await page.unrouteAll();
});
