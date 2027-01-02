// The phone view against the same made-up state as the console: everything in
// it can be reached with a finger, and read without a pointer to hover with.

import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import type { Container, HoloState } from "../shared/types.ts";
import { close, container, fake, listen, now, push, reset } from "./fake.ts";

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
      { tap: [HOME, '.pk-host[data-pick="h:beta"]'], says: ["GPU 51 °C", "uptime 3 d"] },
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
  health: (st) => [{ tap: ['[data-pk="alerts"]', ".h-ok:not(.snoozed) summary"], says: [...st.health.map((i) => i.subject), "no data · data from 3h ago"] }],
  snoozed: (st) => [{ tap: ['[data-pk="alerts"]', ".snoozed summary"], says: st.snoozed.map((s) => s.subject) }],
  pulls: (st) => [
    { tap: ['[data-pk="sessions"]'], says: [...st.pulls.map((p) => p.title), "bob · from a fork"] },
    { tap: [HOME], says: ["Tidy up · alice"] },
  ],
  worktrees: (st) => [
    { tap: ['[data-pk="sessions"]', '[data-wt="spare"] summary', '[data-wt="rest"] summary'], says: [...st.worktrees.map((w) => w.path), "PR not known"] },
    { tap: [HOME, '.pk-card[data-page="view:worktrees"]'], says: st.worktrees.map((w) => w.path) },
  ],
  quotas: () => [{ tap: [HOME], says: ["Claude", "92%", "40%", "12 points over an even pace", "17 points under", "Codex", "please log in"] }],
  sources: () => [{ tap: more("view:sources"), says: ["Prometheus", "Grafana", "Sessions", "Public sites", "LAN", "GitHub", "Launcher", "HTTP 401", "answering", "not set up"] }],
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
/** Back on the tab: it is there under a page too, so seeing it is not enough. */
const onTab = () => page.locator("body:not(.pk-page) .pocket").waitFor();
const title = () => page.locator(".pk-bar strong").innerText();
const inSight = async (sel: string) => {
  const box = (await page.locator(sel).boundingBox())!;
  return box.y >= 0 && box.y + box.height <= page.viewportSize()!.height;
};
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
  await onTab();
  await tap('.pk-more[data-page="view:containers"]');
  assert.equal(await rows().count(), 5, "come to anew, it is whole");

  // one longer than the screen is left where it was
  push((st) => {
    for (let i = 10; i < 60; i++) st.hosts[1].containers.push(container("beta", `many${i}`));
  });
  await rows().filter({ hasText: "many59" }).waitFor();
  const list = page.locator(".pk-view");
  await rows().filter({ hasText: "many40" }).evaluate((el) => el.scrollIntoView({ block: "center" }));
  const was = await list.evaluate((el) => el.scrollTop);
  assert.ok(was > 500);
  await rows().filter({ hasText: "many40" }).tap();
  await page.locator(".detail h2", { hasText: "many40" }).waitFor();
  await page.goBack();
  await list.waitFor();
  assert.equal(await list.evaluate((el) => el.scrollTop), was);
});

test("stopped containers of a machine that is down are its problem, not theirs", async () => {
  const line = page.locator('.pk-more[data-page="view:containers"]');
  assert.match(await line.innerText(), /5 · 1 stopped/);
  push((st) => st.hosts[2].containers.push(container("gamma", "asleep", { status: "exited" })));
  await line.filter({ hasText: "6 · 1 stopped" }).waitFor();
});

test("what was put off is brought back from its list, which stays open", async () => {
  await search("later");
  await page.locator(".search [role=option]", { hasText: "Alert later" }).tap();
  await tap('.pk-row.found [data-wake]');
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>(".pk-row.found [data-wake]")?.disabled);
  assert.deepEqual(fake.written.map((w) => [w.method, w.url, (w.body as { key: string }).key]), [["DELETE", "/api/snooze", "alert:later"]]);
  assert.equal(await title(), "Alerts");
  assert.ok(await page.locator(".pk-view").isVisible());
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
  // the row it must land on, by its key, or the card where there is one
  for (const [words, name, list, there] of [
    ["#7", "Tidy up", "Open pull requests", '.pk-row.found[data-key^="pr:"]'],
    ["app-tidy", "tidy up", "Worktrees", '.pk-row.found[data-key="wt:/work/app-tidy"]'],
    ["alert disk", "Alert disk", "Alerts", '.pk-row.found[data-key="alert:disk"]'],
    ["later", "Alert later", "Alerts", '.pk-row.found[data-key="put:alert:later"]'],
    ["example.com cert", "*.example.com", "Maintenance", '.pk-row.found[data-key="health:c1"]'],
    ["401", "GitHub", "Sources", '.pk-row.found[data-key="src:github"]'],
    ["codex", "Codex", "Quota used", '.pk-row.found[data-key="q:codex"]'],
    ["gamma", "gamma", "", ".pk-hero"],
    ["cve db", "db", "alpha", ".detail h2"],
  ]) {
    await search(words);
    await page.locator(".search [role=option]", { hasText: name }).first().tap();
    await page.locator(there, { hasText: name }).waitFor();
    assert.equal(await title(), list, words);
    // one step back is where the search was opened from
    await page.goBack();
    await onTab();
  }
  await search("cert");
  assert.doesNotMatch(await page.locator(".search li", { hasText: "*.example.com" }).innerText(), /\bok\b/, "the mark of a row is for the eyes");
  await page.goBack();
  await onTab();
});

test("the search in a long log: what there is goes first, the rest is counted, and the row comes into sight", async () => {
  push((st) => {
    st.hosts[0].cpu = 0.77;
    st.events.unshift(...["flappy", "flappy", "other", "flappy"].map((subject, i) => ({ at: now - i * 1000, kind: "container_down" as const, host: "beta", subject, detail: "exited" })));
    for (let i = 0; i < 80; i++) st.events.push({ at: now - i * 1000, kind: "container_down", host: "beta", subject: `web${i}`, detail: "exited" });
  });
  await page.locator(".pk-figs", { hasText: "77%" }).waitFor();
  // the log starts with these very words; the containers only have them somewhere
  await search("droid web");
  const found = await page.locator(".search [role=option] strong").allInnerTexts();
  assert.deepEqual(found.slice(0, 2), ["web", "web"]);
  assert.equal(found.length, 50);
  await page.locator(".search .none", { hasText: "more" }).waitFor();
  // twice in a row, something else, and once more before: the last time will do
  await page.locator(".search input").fill("flappy");
  assert.equal(await page.locator(".search [role=option]").count(), 1);
  await page.locator(".search input").fill("web71");
  await page.locator(".search [role=option]").first().tap();
  await page.locator(".pk-row.found", { hasText: "web71" }).waitFor();
  assert.ok(await inSight(".pk-row.found"));
  // asked for again from a keyboard, with the row filtered out
  await page.locator(".pk-filter input").fill("nothing like it");
  await page.locator(".pk-view .empty").waitFor();
  await page.keyboard.press("Control+k");
  await page.locator(".search input").fill("web71");
  await page.keyboard.press("Enter");
  await page.locator(".pk-row.found", { hasText: "web71" }).waitFor();
  assert.ok(await inSight(".pk-row.found"));
});

test("nothing is cut off sideways on the phone, not even on a narrow one with long names", async () => {
  const long = "a-name-without-a-single-gap-that-goes-on-for-more-than-sixty-letters";
  push((st) => {
    st.hosts[0].containers.push(container("alpha", long, { image: `registry.example.com/${long}`, vulns: { critical: 1, high: 1, medium: 0, low: 0, fixableCritical: 0, fixableHigh: 0 } }));
    st.routes[0].url = `https://${long}.example.com`;
    st.lan[0].names = [long];
    st.worktrees[0].path = `/work/${long}`;
    st.pulls[0].title = long;
    st.events.unshift({ at: now, kind: "container_down", host: "alpha", subject: long, detail: "exited" });
    st.sources.github.error = long;
  });
  await page.locator(".pocket", { hasText: long }).waitFor();
  const wide: string[] = [];
  const check = async (sel: string, what: string) => {
    const over = await page.locator(sel).evaluate((el) => el.scrollWidth - el.clientWidth);
    if (over > 0) wide.push(`${what}: ${over} px`);
  };
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await tap(HOME);
    const pages = await page.locator(".pk-more").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.page!));
    assert.equal(pages.length, 6);
    for (const id of [...pages, "view:worktrees"]) {
      await tap(`.pocket [data-page="${id}"]`);
      await check(id.startsWith("view:") ? ".pk-view" : ".panel .body", `${id} at ${width}`);
      await page.goBack();
      await onTab();
    }
    for (const tab of ["home", "sessions", "alerts"]) {
      await tap(`[data-pk="${tab}"]`);
      await check(".pocket", `${tab} at ${width}`);
    }
  }
  assert.deepEqual(wide, []);
});
