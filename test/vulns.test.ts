// What the card of a container gets from vulnwatch's report.

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "holonet-vulns-"));
process.env.HOLONET_DATA_DIR = dir;
process.env.HOLONET_VULNWATCH_TOKEN_FILE = join(dir, "token");
writeFileSync(join(dir, "token"), "secret\n");
const { saveSettings, settings } = await import("../server/settings.ts");
const { vulnDetails } = await import("../server/vulns.ts");

test("findings carry what the flaw is, when vulnwatch says it", async (ctx) => {
  assert.ok(saveSettings({ ...settings(), vulnwatchUrl: "http://vulnwatch.test" }).ok);
  const found = (id: string, more = {}) => ({ id, pkg: "git", installed: "1", fixed: "2", severity: "CRITICAL", purl: "pkg:deb/debian/git@1", ...more });
  const statement = { "@id": "x#1", status: "not_affected", justification: "component_not_present" };
  ctx.mock.method(globalThis, "fetch", async () => Response.json({
    deployments: [{
      host: "server1", container: "web", tag: "1.0", scanned_at: null, kev: [],
      findings: [found("CVE-1", { title: "git: Heap corruption" }), found("CVE-2"), found("CVE-3", { title: 7 }), found("CVE-4", { title: "x".repeat(5000) })],
      assessed: [found("CVE-5", { title: "git: Something else", statement })],
    }],
  }));
  const d = await vulnDetails("server1", "web");
  assert.deepEqual(d.findings.map((f) => f.title?.length), [20, undefined, undefined, 300]);
  assert.equal(d.assessed[0].title, "git: Something else");
});
