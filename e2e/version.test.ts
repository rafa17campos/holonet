// A page left open when a new version is deployed: it says so, and loads it
// only when told to. Needs the client built and a browser.

import assert from "node:assert/strict";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from "playwright";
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

const DESK = { viewport: { width: 1600, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const open = async (view: "text" | "map", on: BrowserContextOptions = DESK) => {
  reset();
  context = await browser.newContext({ locale: "en-US", ...on });
  await context.addInitScript((v) => {
    localStorage.setItem("holonet.view", v);
    localStorage.setItem("holonet.legendSeen", "1");
  }, view);
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(url);
  await page.locator(on === PHONE ? ".pk-host" : view === "text" ? ".cx-list [data-i]" : '.panel .body [data-pick]').first().waitFor();
  loads = 0;
  page.on("load", () => loads++);
};
const notice = () => page.locator(".new-version", { hasText: "new version" });
const version = () => page.locator("script[src]").getAttribute("src");
/** The server comes back, and the page has asked what version there is. */
const redeploy = async (name: string) => {
  const answer = page.waitForResponse((r) => r.url() === `${url}/` && !r.request().isNavigationRequest());
  deploy(name);
  await (await answer).finished();
  await new Promise((r) => setTimeout(r, 300));
};
const shot = async (name: string) => {
  if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, `${name}.png`) });
};

for (const [name, view, on] of [["console", "text", DESK], ["map", "map", DESK], ["phone", "map", PHONE]] as const)
  test(`${name}: a new version is told, and loaded only when asked to`, async () => {
    await open(view, on);
    await redeploy(""); // the server restarts with the same files
    assert.equal(await notice().count(), 0);
    await redeploy("v2-");
    await notice().waitFor();
    assert.equal(loads, 0);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing is cut off");
    await shot(`version-${name}`);
    const loaded = page.waitForEvent("load");
    await notice().locator("button").click();
    await loaded;
    assert.match((await version())!, /assets\/v2-/);
    await redeploy("v2-");
    assert.equal(await notice().count(), 0, "this is the new one");
  });

test("going back to the version that is open takes the notice away", async () => {
  await open("text");
  await redeploy("v2-");
  await notice().waitFor();
  await redeploy("");
  await notice().waitFor({ state: "detached" });
});

test("loading it asks before throwing away a half-written form", async () => {
  await open("text");
  for (const k of ["9", "Enter", "e"]) await page.keyboard.press(k);
  const field = page.locator('.panel .detail [data-path$="|name"]');
  await field.fill("Laptop");
  await redeploy("v2-");
  let asked = 0;
  page.on("dialog", (d) => (asked++, d.dismiss()));
  await notice().locator("button").click();
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual([asked, loads, await field.inputValue()], [1, 0, "Laptop"]);
});

test("the summary of what happened is still there after loading the new version", async () => {
  await open("text");
  const since: number[] = [];
  const outage = { kind: "host", subject: "beta", host: "beta", from: now - HOUR, to: now - HOUR / 2, times: 1 };
  fake.digest = (from) => (since.push(from), { from, total: 1, done: [], outages: [outage], alerts: [], deployed: [], gone: [], updates: [], lan: [], vulns: { better: 0, worse: [] } });
  await page.evaluate((at) => {
    localStorage.setItem("holonet.lastSeen", String(at));
    document.dispatchEvent(new Event("visibilitychange")); // back after two hours
  }, now - 2 * HOUR);
  const digest = page.locator(".digest", { hasText: "beta" });
  await digest.waitFor();
  await redeploy("v2-");
  const loaded = page.waitForEvent("load");
  await notice().locator("button").click();
  await loaded;
  await digest.waitFor();
  assert.deepEqual(since, [now - 2 * HOUR, now - 2 * HOUR]);
});
