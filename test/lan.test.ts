// The LAN scan against devices that misbehave: every probe ends, whatever answers.

import assert from "node:assert/strict";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { test } from "node:test";
import { httpGet, sshBanner, titleOf, tlsCert } from "../server/lan.ts";

async function withDevice(talk: (s: Socket) => void, run: (port: number) => Promise<void>): Promise<void> {
  const open = new Set<Socket>();
  const server: Server = createServer((s) => {
    open.add(s);
    s.on("error", () => undefined);
    s.on("close", () => open.delete(s));
    talk(s);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    await run((server.address() as AddressInfo).port);
  } finally {
    for (const s of open) s.destroy();
    server.close();
  }
}
/** Says something every so often, for ever. */
const drip = (s: Socket, what: string, first = "") => {
  if (first) s.write(first);
  const timer = setInterval(() => s.write(what), 40);
  s.on("close", () => clearInterval(timer));
};
const within = async <T>(ms: number, p: Promise<T>): Promise<T> => {
  const from = Date.now();
  const v = await p;
  assert.ok(Date.now() - from < ms, `took ${Date.now() - from} ms`);
  return v;
};

test("an SSH banner is read", () => withDevice((s) => s.write("SSH-2.0-OpenSSH_10.0\r\n"), async (port) => assert.equal(await sshBanner("127.0.0.1", port), "SSH-2.0-OpenSSH_10.0")));

test("a banner that never ends is given up on", async () => {
  await withDevice((s) => drip(s, "x"), async (port) => assert.equal(await within(1500, sshBanner("127.0.0.1", port, 300)), null));
  await withDevice((s) => s.write("x".repeat(1 << 20)), async (port) => assert.equal(await within(1500, sshBanner("127.0.0.1", port, 10_000)), null));
  await withDevice((s) => s.end(), async (port) => assert.equal(await within(1500, sshBanner("127.0.0.1", port, 10_000)), null));
});

test("a page that never ends is cut", () =>
  withDevice((s) => drip(s, "x", "HTTP/1.1 200 OK\r\n\r\n<title>hi</title>"), async (port) => {
    const got = await within(2000, httpGet(`http://127.0.0.1:${port}/`, 200).catch((e: Error) => e.message));
    assert.match(typeof got === "string" ? got : got.body, /timeout|<title>hi/);
  }));

test("headers that never end are cut", () =>
  withDevice((s) => drip(s, "x", "HTTP/1.1 200 OK\r\nX-A: "), (port) => assert.rejects(within(2000, httpGet(`http://127.0.0.1:${port}/`, 200)))));

test("a TLS port that says nothing useful is given up on", () => withDevice((s) => drip(s, "\x16"), async (port) => assert.equal(await within(1500, tlsCert("127.0.0.1", port, 300)), null)));

test("the title of a page, at once however odd the page is", () => {
  assert.equal(titleOf('<html><TITLE lang="en">\n My  router &amp; co </TITLE>'), "My router & co");
  assert.equal(titleOf("<title></title>"), null);
  assert.equal(titleOf("<h1>none</h1>"), null);
  const from = performance.now();
  assert.equal(titleOf("<title".repeat(40_000)), null);
  assert.ok(performance.now() - from < 200);
});
