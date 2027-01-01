// A page left open when a new version is deployed: it loads it by itself, but
// never while something is being written. Needs the client built and a browser.

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { close, deploy, fake, HOUR, listen, now, reset } from "./fake.ts";

let browser: Browser;
let context: BrowserContext;
let page: Page;
let url: string;
let loads = 0;

before(async () => {
  url = await listen();
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  close();
});
afterEach(() => context.close());
beforeEach(async () => {
  reset();
  context = await browser.newContext({ locale: "en-US", viewport: { width: 1600, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem("holonet.view", "text");
    localStorage.setItem("holonet.legendSeen", "1");
  });
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.clock.install();
  await page.goto(url);
  await ready();
  loads = 0;
  page.on("load", () => loads++);
});

const ready = () => page.locator(".cx-list [data-i]").first().waitFor();
const version = () => page.locator("script[src]").getAttribute("src");
/** The page has asked for the newest version, and had time to act on it. */
const asked = async (act: () => void) => {
  const answer = page.waitForResponse((r) => r.url() === `${url}/` && !r.request().isNavigationRequest());
  act();
  await (await answer).finished();
  await pass(3000);
};
/** Time goes by for the page, and a reload it asked for has time to be seen. */
const pass = async (ms: number) => {
  await page.clock.runFor(ms);
  await new Promise((r) => setTimeout(r, 500));
};

test("with nobody at it, the page loads the new version, once", async () => {
  const loaded = page.waitForEvent("load");
  deploy("v2-");
  await loaded;
  await ready();
  assert.match((await version())!, /assets\/v2-/);
  await asked(() => deploy("v2-")); // the server restarts with the same files
  assert.equal(loads, 1);
});

test("a form that is open waits, and so does whoever has just touched something", async () => {
  await page.keyboard.press("9");
  await page.keyboard.press("Enter");
  await page.keyboard.press("e");
  const field = page.locator('.panel .detail [data-path$="|name"]');
  await field.fill("Laptop");
  await asked(() => deploy("v2-"));
  await pass(35_000);
  assert.equal(await field.inputValue(), "Laptop");
  assert.equal(loads, 0);

  page.on("dialog", (d) => d.accept());
  await page.locator('.cx-nav [data-view="log"]').click(); // leaves the form
  await field.waitFor({ state: "detached" });
  await pass(10_000);
  assert.equal(loads, 0, "somebody is still there");
  const loaded = page.waitForEvent("load");
  await page.clock.runFor(25_000);
  await loaded;
  assert.match((await version())!, /assets\/v2-/);
});

test("a new version that does not come is not asked for again and again", async () => {
  // something in between keeps giving the old page to whoever loads it
  const old = await (await fetch(url)).text();
  await page.route(`${url}/`, (route) => (route.request().isNavigationRequest() ? route.fulfill({ contentType: "text/html", body: old }) : route.continue()));
  const loaded = page.waitForEvent("load");
  deploy("v2-");
  await loaded;
  await ready();
  await asked(() => deploy("v2-"));
  assert.equal(loads, 1);
});

test("the summary of what happened is still there after loading the new version", async () => {
  const since: number[] = [];
  const outage = { kind: "host", subject: "beta", host: "beta", from: now - HOUR, to: now - HOUR / 2, times: 1 };
  fake.digest = (from) => (since.push(from), { from, total: 1, done: [], outages: [outage], alerts: [], deployed: [], gone: [], updates: [], lan: [], vulns: { better: 0, worse: [] } });
  await page.evaluate((at) => {
    localStorage.setItem("holonet.lastSeen", String(at));
    document.dispatchEvent(new Event("visibilitychange")); // back after two hours
  }, now - 2 * HOUR);
  const digest = page.locator(".digest", { hasText: "beta" });
  await digest.waitFor();
  const loaded = page.waitForEvent("load");
  deploy("v2-");
  await loaded;
  await digest.waitFor();
  assert.deepEqual(since, [now - 2 * HOUR, now - 2 * HOUR]);
});
