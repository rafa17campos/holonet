// The Python hook against a real HTTP server: it reports, and its token stays with holonet.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const skip = spawnSync("python3", ["--version"]).status === 0 ? false : "no python3 here";
const dir = mkdtempSync(join(tmpdir(), "holonet-hook-"));

async function listen(answer: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(answer);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

test("the hook reports to holonet, and does not follow a redirect with the token", { skip }, async () => {
  const seen: string[] = [];
  const elsewhere = await listen((req, res) => {
    seen.push(`elsewhere ${req.headers.authorization}`);
    res.end();
  });
  let reported: () => void = () => undefined;
  const report = new Promise<void>((r) => (reported = r));
  const holonet = await listen((req, res) => {
    seen.push(`holonet ${req.headers.authorization}`);
    res.writeHead(302, { Location: `${elsewhere.url}/` }).end();
    reported();
  });
  const hook = spawn("python3", ["hooks/holonet-hook.py"], { env: { PATH: process.env.PATH, HOME: dir, HOLONET_URL: holonet.url, HOLONET_HOOK_TOKEN: "secret" }, stdio: ["pipe", "ignore", "ignore"] });
  hook.stdin.end(JSON.stringify({ session_id: "abc", hook_event_name: "Stop", cwd: "/tmp" }));
  await report;
  // the sender runs on its own: time for it to follow, if it did
  await new Promise((r) => setTimeout(r, 700));
  holonet.close();
  elsewhere.close();
  assert.deepEqual(seen, ["holonet Bearer secret"]);
});
