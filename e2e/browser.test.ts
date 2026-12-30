// The page in a real browser against a real server, with a Prometheus of our
// own to say what is up. Needs the client built (npm run build) and a browser
// (npx playwright install chromium-headless-shell).

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import type { HostSettings, LanDevice, Settings } from "../shared/types.ts";

const dir = mkdtempSync(join(tmpdir(), "holonet-e2e-"));
const port = 20000 + Math.floor(Math.random() * 20000);
const url = `http://localhost:${port}`;
const env = { PATH: process.env.PATH, HOME: dir, HOLONET_DATA_DIR: dir, HOLONET_PORT: String(port), HOLONET_HOOK_TOKEN: "hook", HOLONET_WEB_DIR: "web/dist", HOLONET_LAUNCHER_SOCKET: join(dir, "launcher.sock") };

/** What our Prometheus answers: a machine has a CPU, web and stuck a patched critical CVE; only web has a newer image. */
let cpu: Record<string, number> = { alpha: 0.1, beta: 0.2 };
let failing = false;
let withCve = ["web", "stuck"];
const prometheus = createServer((req, res) => {
  const q = new URL(req.url!, "http://x").searchParams.get("query") ?? "";
  const sample = (metric: Record<string, string>, v: number) => ({ metric, value: [0, String(v)] });
  const jobs = Object.entries(cpu);
  const result =
    q === "up" ? jobs.map(([job]) => sample({ job }, 1))
    : q.includes("node_cpu_seconds_total") ? jobs.map(([job, v]) => sample({ job }, v))
    : q === "wud_containers" ? [sample({ watcher: "alpha", name: "web", image_name: "acme/web", image_tag_value: "1.0", status: "running", update_available: "true", result_tag: "2.0" }, 1), sample({ watcher: "alpha", name: "stuck", image_name: "acme/stuck", image_tag_value: "3.1", status: "running" }, 1)]
    : q === "vulnwatch_deployment_vulnerabilities" || q === "vulnwatch_deployment_vulnerabilities_fixable" ? withCve.map((container) => sample({ host: "alpha", container, severity: "CRITICAL" }, 1))
    : [];
  res.writeHead(failing ? 503 : 200, { "Content-Type": "application/json" }).end(JSON.stringify({ status: "success", data: { result } }));
});

/** A launcher that only knows of quotas: one about to run out, one that never answered and one with plenty left. */
const launcher = createServer((req, res) => {
  const quotas = [{ tool: "claude", limits: [{ scope: null, hours: 5, left: 0.08, resetsAt: Date.now() + 3600_000 }, { scope: null, hours: 168, left: 0.6, resetsAt: Date.now() + 84 * 3600_000 }] }, { tool: "codex", error: "please log in" }, { tool: "agy", limits: [{ scope: "Gemini", hours: 168, left: 0.7, resetsAt: Date.now() + 42 * 3600_000 }] }];
  res.writeHead(req.url === "/quotas" ? 200 : 404).end(JSON.stringify(req.url === "/quotas" ? { quotas } : { error: "not found" }));
});

const machine = (id: string): HostSettings => ({ id, role: { es: "", en: "" }, place: null, lanIp: null, nodeJob: id, winJob: null, ohmJob: null, wudWatcher: id === "alpha" ? id : null, diskMount: null, memNormal: null });
/** LAN devices from an earlier scan; nothing is scanned here. */
const device = (mac: string, ip: string, names: string[], over: Partial<LanDevice> = {}): LanDevice => ({
  mac, ip, names, maker: null, randomMac: false, kind: "pc", what: "computer", brand: null, model: null, host: null, ports: [], services: [],
  firstSeen: Date.now(), lastSeen: Date.now(), online: true, note: null, labelled: false, ...over,
});
let server: ReturnType<typeof spawn>;
let browser: Browser;
let page: Page;

/** Saves settings as the page does; the server then asks everything again. */
const save = (change: Partial<Settings>) =>
  page.evaluate(async (over) => {
    const now = await (await fetch("api/settings")).json();
    const res = await fetch("api/settings", { method: "PUT", headers: { "Content-Type": "application/json", "X-Holonet-Write": "1" }, body: JSON.stringify({ ...now, ...over }) });
    if (!res.ok) throw new Error(await res.text());
  }, change);
const row = (id: string, on = page) => on.locator(`.panel .body [data-pick="h:${id}"]`).first();

before(async () => {
  const seen = [device("00:00:5e:00:53:01", "192.0.2.11", ["Workbench"]), device("00:00:5e:00:53:02", "192.0.2.12", []),
    device("00:00:5e:00:53:03", "192.0.2.13", ["DESKTOP-AB12CD3"], { what: "spotify_speaker", kind: "speaker" })];
  writeFileSync(join(dir, "lan.jsonl"), seen.map((d) => `${JSON.stringify(d)}\n`).join(""));
  launcher.listen(join(dir, "launcher.sock"));
  await once(launcher, "listening");
  prometheus.listen(0, "127.0.0.1");
  await once(prometheus, "listening");
  execFileSync(process.execPath, ["server/auth.ts", "set-password", "alice"], { input: "correct horse", env });
  server = spawn(process.execPath, ["server/main.ts"], { env, stdio: "ignore" });
  browser = await chromium.launch();
  page = await browser.newPage({ locale: "en-US" });
  page.setDefaultTimeout(15_000);
  for (let i = 0; !(await fetch(`${url}/healthz`).catch(() => null))?.ok; i++) {
    assert.ok(i < 50, "the server did not start");
    await new Promise((r) => setTimeout(r, 200));
  }
});
after(async () => {
  await browser?.close();
  server?.kill();
  prometheus.close();
  launcher.close();
});

test("logging in, and machines that come and go on an open page", async () => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.fill("[name=username]", "alice");
  await page.fill("[name=password]", "correct horse");
  await page.click(".gate form button[type=submit]");
  await page.click(".legend .close"); // it opens by itself on the first visit
  await page.click('[data-tab="systems"]');
  await save({ prometheusUrl: `http://127.0.0.1:${(prometheus.address() as AddressInfo).port}`, hosts: [machine("alpha"), machine("beta")] });
  await row("alpha").waitFor();
  await row("beta").waitFor();

  // new numbers arrive while the keyboard is on a row
  await row("alpha").focus();
  cpu = { alpha: 0.77, beta: 0.2 };
  await save({ factions: { web: "probe" } }); // something the server asks again for
  await page.locator('.panel .body [data-pick="h:alpha"]', { hasText: "77" }).first().waitFor();
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.pick), "h:alpha", "the focus stays");

  await save({ hosts: [machine("alpha")] });
  await row("beta").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
});

test("a critical CVE says what to do about it, and is red only when there is something", async () => {
  await page.click('[data-tab="threats"]');
  const cve = (name: string) => page.locator(`.panel .body [data-pick="c:alpha/${name}"]`);
  await cve("web").locator(".bad-text", { hasText: "Update to 2.0" }).waitFor();
  await cve("stuck").locator(".warn-text", { hasText: "Wait: this is the newest image" }).waitFor();
  assert.match((await page.locator(".strip .chip.bad").allTextContents()).join(), /1 with a CVE to deal with/);
  assert.match((await page.locator('[data-tab="threats"] b').allTextContents()).join(), /1,1/, "one to deal with, one that waits");
  const card = page.locator(".panel .detail");
  await cve("web").click();
  await card.locator(".needs.bad", { hasText: "Update to 2.0" }).waitFor();
  await cve("stuck").click();
  await card.locator(".needs:not(.bad)", { hasText: "Wait: this is the newest image" }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, "cve-wait.png") });
  await page.keyboard.press("Escape");
  await page.click('[data-tab="systems"]');
});

test("with only a CVE that waits for its image nothing presses, but not all is clear", async () => {
  withCve = ["stuck"];
  await save({ factions: { web: "protocol" } }); // asks again
  await page.locator(".strip .chip.bad", { hasText: "CVE" }).waitFor({ state: "detached" });
  const phone = await browser.newPage({ locale: "en-US", viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() });
  await phone.goto(url);
  await phone.locator('[data-pk="alerts"] b.warn', { hasText: "1" }).waitFor();
  assert.equal(await phone.locator('.pk-card[data-page="list:threats"]').count(), 0);
  await phone.click('[data-pk="alerts"]');
  await phone.locator('[data-pick="c:alpha/stuck"]', { hasText: "Wait: this is the newest image" }).waitFor();
  assert.equal(await phone.locator(".pk-calm").count(), 0);
  await phone.close();
  withCve = ["web", "stuck"];
  await save({ factions: { web: "probe" } });
  await page.locator(".strip .chip.bad", { hasText: "CVE" }).waitFor();
});

test("text mode: a LAN device is named from its row, without leaving the page", async () => {
  await page.click(".btn.view");
  const name = page.locator('.textview [data-pick="l:00:00:5e:00:53:02"]');
  const card = page.locator(".panel .detail");
  assert.equal(await name.textContent(), "No name");
  assert.equal(await card.isVisible(), false);
  await name.click();
  await card.locator("[data-edit]").click();
  assert.equal(await page.locator(".textview").isVisible(), true, "still in text mode");
  assert.equal(await page.locator(".panel .body").isVisible(), false, "only the card");
  await card.locator('[data-path$="|name"]').fill("Laptop");
  await card.locator("[data-save]").click();
  await name.locator("b", { hasText: "Laptop" }).waitFor();
  await card.locator("h2", { hasText: "Laptop" }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: join(process.env.E2E_SHOTS, "text-card.png") });
  await page.keyboard.press("Escape");
  await card.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.pick), "l:00:00:5e:00:53:02", "the focus goes back to the row");
  assert.match((await page.locator(".textview tr", { hasText: "DESKTOP-AB12CD3" }).textContent())!, /Windows PC/, "saved as a speaker, right before any scan");
});

test("text mode: the focus survives new data and links; a form is never of another device", async () => {
  const pick = (n: number) => page.locator(`.textview [data-pick="l:00:00:5e:00:53:0${n}"]`);
  const card = page.locator(".panel .detail");
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.pick);
  const label = (name: string | null, host: string | null) => ({ name, what: null, host, note: null });

  // new data redraws the page while the keyboard is on a row
  await pick(1).focus();
  await save({ lanLabels: { "00:00:5e:00:53:01": label(null, "alpha"), "00:00:5e:00:53:02": label("Tablet", null) } });
  await pick(2).locator("b", { hasText: "Tablet" }).waitFor();
  assert.equal(await focused(), "l:00:00:5e:00:53:01", "the focus stays");

  // from the card of a device to that of its machine, and back to the page
  await pick(1).click();
  await card.locator('[data-pick="h:alpha"]').click();
  await card.locator("h2", { hasText: "alpha" }).waitFor();
  await page.keyboard.press("Escape");
  await card.waitFor({ state: "hidden" });
  assert.equal(await focused(), "l:00:00:5e:00:53:01", "back to the row it started from");

  // another device while a form is open: at once if nothing was typed, else asking
  const asked: string[] = [];
  let answer = false;
  page.on("dialog", (d) => (asked.push(d.message()), answer ? d.accept() : d.dismiss()));
  const field = (n: number) => card.locator(`[data-path="lanLabels|00:00:5e:00:53:0${n}|name"]`);
  await pick(2).click();
  await card.locator("[data-edit]").click();
  await pick(3).click();
  await card.locator("h2", { hasText: "DESKTOP-AB12CD3" }).waitFor();
  assert.equal(asked.length, 0);
  await card.locator("[data-edit]").click();
  await field(3).fill("Half written");
  await pick(2).click();
  assert.equal(await field(3).inputValue(), "Half written", "kept when the answer is no");
  answer = true;
  await pick(2).click();
  await card.locator("h2", { hasText: "Tablet" }).waitFor();
  assert.equal(asked.length, 2);
  assert.equal(await card.locator("[data-form]").count(), 0);

  // a card does not follow you to the other view
  await page.click(".btn.view");
  assert.equal(await card.isVisible(), false);
});

test("what is spent of the plans: a chip that leads there, bars with their mark, and who does not answer", async () => {
  await page.goto(url);
  await page.locator(".strip .chip", { hasText: "Quotas: no signal" }).waitFor();
  await page.locator(".strip .chip", { hasText: "Claude · 5 h: 92% used" }).click();
  const list = page.locator(".panel .quotas");
  await list.waitFor();
  assert.deepEqual(await list.locator(".bar em").allTextContents(), ["92%", "40%", "30%"]);
  const bars = await list.locator(".bar i").evaluateAll((els) => els.map((e) => ({ cls: e.className, pace: Number((e as HTMLElement).style.getPropertyValue("--p")) })));
  assert.deepEqual(bars.map((b) => b.cls), ["crit pace", " pace", " pace"]);
  // the mark moves with the clock: 0.01 is three minutes of the 5 hours
  [0.8, 0.5, 0.75].forEach((pace, i) => assert.ok(Math.abs(bars[i].pace - pace) <= 0.03, `mark ${i} at ${bars[i].pace}, not ${pace}`));
  await page.locator(".strip .chip.tip", { hasText: "Give the next job to Antigravity · Gemini: 70% free (week), resets in 1 d" }).waitFor();
  assert.match(await list.locator(".quota-err").innerText(), /Codex.*not answering/s);
  const phone = await browser.newPage({ locale: "en-US", viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() });
  await phone.goto(url);
  await phone.locator(".pk-card", { hasText: "Claude · 5 h: 92% used" }).waitFor();
  await phone.locator(".pocket .quotas").waitFor();
  await phone.locator(".pk-card.tip", { hasText: "Antigravity · Gemini" }).click();
  await phone.locator(".detail .quotas").waitFor();
  await phone.close();
  await page.click(".btn.view");
  await page.locator("#tv-now", { hasText: "92% used" }).waitFor();
  await page.locator("#tv-now .tv-tip", { hasText: "Antigravity · Gemini" }).waitFor();
  await page.locator("#tv-quotas tr", { hasText: "please log in" }).waitFor();
  await page.click(".btn.view");
});

test("the fuel on the map leads to the quotas, and the summary of what happened opens with the headline", async () => {
  await page.goto(url);
  const fuel = page.locator(".tooltip", { hasText: "FUEL" });
  await page.locator(".strip .chip.tip").waitFor();
  const map = (await page.locator("#map").boundingBox())!;
  const over = async () => {
    for (let x = map.width * 0.2; x < map.width * 0.6; x += 25) {
      for (let y = map.height * 0.75; y < map.height * 0.97; y += 30) {
        await page.mouse.move(x, y);
        if (!(await fuel.isVisible())) continue;
        // the store is next to the tanks, with a gap between them
        const edge = async (from: number, seen: boolean) => {
          for (let at = from; at < from + 150; at += 3) {
            await page.mouse.move(at, y);
            if ((await fuel.isVisible()) === seen) return at;
          }
          return assert.fail(seen ? "no store next to the tanks" : "the tanks have no end");
        };
        return page.mouse.click((await edge(await edge(x, false), true)) + 5, y);
      }
    }
    assert.fail("no fuel depot on the map");
  };
  await page.click('[data-tab="log"]');
  await over();
  await page.locator(".panel .body .quotas").waitFor();
  assert.equal(await page.locator(".panel .detail").isVisible(), false);

  await page.route("**/api/digest*", (r) => r.fulfill({ json: { from: Date.now() - 7200_000, to: Date.now(), outages: [], alerts: [], done: [{ subject: "tidy up", project: "app", at: Date.now(), times: 1 }], deployed: [], gone: [], updates: [], lan: [], vulns: { worse: [], better: 0 } } }));
  // leaving the page writes the last visit down: set it when the next one starts
  await page.addInitScript(() => localStorage.setItem("holonet.lastSeen", String(Date.now() - 7200_000)));
  await page.reload();
  const headline = page.locator(".digest .headline");
  await headline.filter({ hasText: "Give the next job to Antigravity · Gemini" }).waitFor();
  await page.click('[data-tab="log"]');
  await headline.click();
  await page.locator(".panel .body .quotas").waitFor();
  await page.click(".digest .close");
});

test("a source that fails is told, also on the phone", async () => {
  failing = true;
  await save({ hosts: [machine("alpha")], factions: { web: "protocol" } });
  await page.locator(".strip .chip", { hasText: "Prometheus: no signal" }).waitFor();
  const phone = await browser.newPage({ locale: "en-US", viewport: { width: 390, height: 844 }, storageState: await page.context().storageState() });
  await phone.goto(url);
  await phone.locator(".pk-card", { hasText: "Prometheus: no signal" }).waitFor();
  await phone.locator('.pk-card[data-page="list:threats"]', { hasText: "web" }).waitFor();
  await phone.click('[data-pk="alerts"]');
  assert.equal(await phone.locator(".pk-calm").count(), 0);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({ path: join(process.env.E2E_SHOTS, "desktop.png") });
    await phone.screenshot({ path: join(process.env.E2E_SHOTS, "phone-alerts.png") });
    await phone.click('[data-pk="home"]');
    await phone.screenshot({ path: join(process.env.E2E_SHOTS, "phone-home.png") });
  }
});
