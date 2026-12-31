// The phone view against the same made-up state as the console: everything in
// it can be reached with a finger, and read without a pointer to hover with.

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { Container, HoloState } from "../shared/types.ts";
import { close, fake, listen, now, push, reset } from "./fake.ts";

/**
 * Where a phone has each part of the state: what to tap, one after another, and
 * what must be readable there. As in console.test.ts, a new field of HoloState
 * does not compile until it is said here; null = not a thing to list.
 */
type Told = { tap: string[]; says: string[] }[];
const HOME = '[data-pk="home"]';
const more = (page: string) => [HOME, `.pk-more[data-page="${page}"]`];
const PLACES: { [K in keyof HoloState]: ((st: HoloState) => Told) | null } = {
  generatedAt: null,
  settings: null, // its own dialog
  hosts: (st) => {
    const all = st.hosts.flatMap((h) => h.containers);
    const names = (list: Container[]) => list.map((c) => `${c.name}\n${c.host} ·`);
    return [
      { tap: [HOME], says: [...st.hosts.map((h) => h.id), "CPU 62%", "RAM 20%", "Disk 30%"] },
      { tap: more("view:containers"), says: [...names(all), "stopped", "2.0", "acme/db:1.0"] },
      { tap: more("view:cves"), says: [...names(all.filter((c) => c.vulns)), "high only"] },
      { tap: ['[data-pk="alerts"]'], says: [...st.hosts.flatMap((h) => h.alerts).map((a) => a.name), "1.0 → 2.0"] },
    ];
  },
  sessions: (st) => [{ tap: ['[data-pk="sessions"]'], says: st.sessions.map((s) => s.name) }],
  routes: (st) => [{ tap: more("list:routes"), says: st.routes.map((r) => r.url.replace("https://", "")) }],
  events: () => [{ tap: more("list:log"), says: ["task s3", "cron", "gamma"] }],
  strayAlerts: (st) => [{ tap: ['[data-pk="alerts"]'], says: st.strayAlerts.map((a) => a.name) }],
  lan: (st) => [{ tap: more("list:lan"), says: st.lan.map((d) => d.ip) }],
  health: (st) => [{ tap: ['[data-pk="alerts"]', ".h-ok:not(.snoozed) summary"], says: st.health.map((i) => i.subject) }],
  snoozed: (st) => [{ tap: ['[data-pk="alerts"]', ".snoozed summary"], says: st.snoozed.map((s) => s.subject) }],
  pulls: (st) => [{ tap: ['[data-pk="sessions"]'], says: st.pulls.map((p) => p.title) }],
  worktrees: (st) => [
    { tap: ['[data-pk="sessions"]', '[data-wt="spare"] summary', '[data-wt="rest"] summary'], says: st.worktrees.map((w) => w.path) },
    { tap: [HOME, '.pk-card[data-page="view:worktrees"]'], says: st.worktrees.map((w) => w.path) },
  ],
  quotas: () => [{ tap: [HOME], says: ["Claude", "92%", "even pace", "Codex", "please log in"] }],
  sources: () => [{ tap: more("view:sources"), says: ["Prometheus", "Grafana", "Sessions", "Public sites", "LAN", "GitHub", "HTTP 401", "answering", "not set up"] }],
};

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
  context = await browser.newContext({ locale: "en-US", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.locator(".pk-host").first().waitFor();
});

/** What can be read on the page that is open, or on the tab when there is none. */
const text = async () => (await page.locator("body.pk-page .panel, body:not(.pk-page) .pocket").innerText()).replace(/[ \t]+/g, " ");
const rows = () => page.locator(".pk-view .pk-row");
const tap = async (...sels: string[]) => {
  for (const s of sels) await page.locator(s).first().tap();
};
const search = async (words: string) => {
  await tap(".btn.find");
  await page.locator(".search input").fill(words);
};

test("everything in the state can be reached and read on a phone", async () => {
  for (const [field, places] of Object.entries(PLACES) as [string, ((st: HoloState) => Told) | null][]) {
    for (const { tap: way, says } of places ? places(fake.state) : []) {
      assert.ok(says.length, `nothing to look for: ${field}`);
      await tap(...way);
      const shown = (await text()).toLowerCase();
      for (const s of says) assert.ok(shown.includes(s.toLowerCase()), `${field}: «${s}» is not at ${way.join(" → ")}:\n${shown}`);
    }
  }
});

test("a list: filtering it, a card from it, and back to where it was", async () => {
  await tap(...more("view:containers"));
  assert.equal(await page.locator(".pk-bar strong").innerText(), "Containers");
  assert.equal(await rows().count(), 5);
  const field = page.locator(".pk-filter input");
  await field.fill("web host:alpha");
  assert.equal(await rows().count(), 1);
  assert.equal(await page.locator(".pk-filter output").innerText(), "1/5");
  // new data neither empties the field nor takes the keyboard away
  push((st) => (st.hosts[0].containers[0].tag = "1.5"));
  await rows().filter({ hasText: "acme/web:1.5" }).waitFor();
  assert.ok(await field.evaluate((el) => el === document.activeElement));
  await rows().first().tap();
  await page.locator(".detail h2", { hasText: "web" }).waitFor();
  assert.equal(await page.locator(".pk-view").isVisible(), false);
  await page.goBack();
  await page.locator(".pk-view").waitFor();
  assert.equal(await field.inputValue(), "web host:alpha");
  assert.equal(await rows().count(), 1);
  await field.fill("no such thing");
  await page.locator(".pk-view .empty").waitFor();
  await page.goBack();
  assert.equal(await page.locator(".pocket .pk-host").first().isVisible(), true);
  await tap('.pk-more[data-page="view:containers"]');
  assert.equal(await rows().count(), 5, "come to anew, it is whole");
});

test("what fails or runs out leads somewhere", async () => {
  await tap('.pk-card:has-text("GitHub")');
  assert.match(await page.locator(".pk-row.found").innerText(), /GitHub.*HTTP 401/s);
  await page.goBack();
  await tap('.pk-card:has-text("Claude · 5 h: 92% used")');
  await page.locator(".detail .quotas").waitFor();
  await page.goBack();
  await tap(".sources");
  assert.equal(await page.locator(".pk-bar strong").innerText(), "Sources");
  await tap('[data-pk="alerts"]', '.pocket .row:has-text("GitHub")');
  await page.locator(".pk-row.found", { hasText: "GitHub" }).waitFor();
});

test("the search finds what has no card too, and takes to its row", async () => {
  for (const [words, name, there] of [
    ["tidy up", "Tidy up", ".pk-row.found"],
    ["app-tidy", "tidy up", ".pk-row.found"],
    ["alert disk", "Alert disk", ".pk-row.found"],
    ["later", "Alert later", ".pk-row.found"],
    ["example.com cert", "*.example.com", ".pk-row.found"],
    ["401", "GitHub", ".pk-row.found"],
    ["codex", "Codex", ".pk-row.found"],
    ["gamma", "gamma", ".pk-hero"],
    ["cve db", "db", ".detail h2"],
  ]) {
    await search(words);
    await page.locator(".search [role=option]", { hasText: name }).first().tap();
    await page.locator(there, { hasText: name }).waitFor();
    // one step back is where the search was opened from
    await page.goBack();
    await page.locator(".pocket .pk-host").first().waitFor();
  }
  // the log goes last, and there can be more than fit
  push((st) => {
    for (let i = 0; i < 80; i++) st.events.push({ at: now - i * 1000, kind: "container_down", host: "beta", subject: `web${i}`, detail: "exited" });
  });
  await page.waitForTimeout(100);
  await search("web");
  const found = await page.locator(".search [role=option] strong").allInnerTexts();
  assert.deepEqual(found.slice(0, 2), ["web", "web"]);
  assert.equal(found.length, 50);
  await page.locator(".search .none", { hasText: "more" }).waitFor();
});

test("nothing is cut off sideways on the phone, not even on a narrow one", async () => {
  const wide: string[] = [];
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    for (const id of ["containers", "cves", "sources"]) {
      await tap(...more(`view:${id}`));
      const over = await page.locator(".pk-view").evaluate((el) => el.scrollWidth - el.clientWidth);
      if (over > 0) wide.push(`${id} at ${width}: ${over} px`);
      await page.goBack();
    }
    for (const tab of ["home", "sessions", "alerts"]) {
      await tap(`[data-pk="${tab}"]`);
      const over = await page.locator(".pocket").evaluate((el) => el.scrollWidth - el.clientWidth);
      if (over > 0) wide.push(`${tab} at ${width}: ${over} px`);
    }
  }
  assert.deepEqual(wide, []);
});
