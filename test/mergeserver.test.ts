// Merging as the server sees it: a stand-in launcher on a socket, GitHub's
// answers made up, and a passkey signed here.

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "holonet-mergeserver-"));
process.env.HOLONET_DATA_DIR = dir;
process.env.HOLONET_GITHUB_TOKEN_FILE = join(dir, "github.token");
process.env.HOLONET_LAUNCHER_SOCKET = join(dir, "l.sock");
writeFileSync(join(dir, "github.token"), "x");
const { confirmChallenge } = await import("../server/auth.ts");
const { db } = await import("../server/db.ts");
const { refreshPulls } = await import("../server/github.ts");
const { mergePull } = await import("../server/merge.ts");
const { snapshot } = await import("../server/state.ts");

const site = { origin: "http://localhost", rpId: "localhost" };
const who = { user: "alice", role: "owner", session: "s" } as Parameters<typeof mergePull>[0];
const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
const id = randomBytes(32).toString("base64url");
db().prepare("INSERT INTO users (name, role, hash, created_at) VALUES ('alice', 'owner', 'x', 1)").run();
db().prepare("INSERT INTO passkeys (id, user, rp_id, key, counter, name, created_at) VALUES (?, 'alice', 'localhost', ?, 0, 'test', 1)").run(id, keys.publicKey.export({ format: "der", type: "spki" }).toString("base64"));

const sha = (d: string | Buffer) => createHash("sha256").update(d).digest();
/** Says yes to exactly this. */
function yes(pull: object) {
  const asked = confirmChallenge(who, { for: "merge", pull }, site);
  assert.ok("challenge" in asked);
  const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: asked.challenge, origin: site.origin, crossOrigin: false }));
  const authData = Buffer.concat([sha(site.rpId), Buffer.from([5, 0, 0, 0, 0])]);
  return { id, clientData: clientData.toString("base64url"), authData: authData.toString("base64url"), signature: sign("sha256", Buffer.concat([authData, sha(clientData)]), keys.privateKey).toString("base64url") };
}

let answer: [number, object] = [200, { merged: true, branch: "deleted" }];
const asked: unknown[] = [];
const launcher = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const [status, out] = req.method === "GET" ? [200, { owners: ["acme"], deploys: ["acme/app"] }] : (asked.push(JSON.parse(body)), answer);
  res.writeHead(status).end(JSON.stringify(out));
});
before(() => once(launcher.listen(process.env.HOLONET_LAUNCHER_SOCKET), "listening"));
after(() => launcher.close());

const head = "a".repeat(40);
const pull = { repo: "acme/app", number: 7, head, base: "main", deleteBranch: true };
const node = (number: number, over = {}) => ({ number, title: "Tidy", url: `https://github.com/acme/app/pull/${number}`, state: "OPEN", updatedAt: "2026-01-01T00:00:00Z", mergeable: "MERGEABLE", headRefOid: head, baseRefName: "main", statusCheckRollup: { state: "SUCCESS" }, ...over });
const github = (nodes: object[]) => Response.json({ data: { viewer: { repositories: { nodes: [{ nameWithOwner: "acme/app", deleteBranchOnMerge: false, pullRequests: { nodes } }, { nameWithOwner: "other/app", pullRequests: { nodes: [node(1, { url: "u" })] } }] } } } });
const merge = (ref: object) => mergePull(who, { pull: ref, proof: yes(ref) }, site);
const log = () => (db().prepare("SELECT action, detail FROM audit ORDER BY id DESC LIMIT 1").get() as { action: string; detail: string });

test("only what is on the list, as it is on the list, reaches the launcher", async (ctx) => {
  ctx.mock.method(globalThis, "fetch", async () => github([node(7), node(8, { baseRefName: "feature" }), node(9, { statusCheckRollup: { state: "PENDING" } })]));
  await refreshPulls();
  assert.deepEqual(snapshot().pulls.map((p) => [p.repo, p.number, p.merge]), [["acme/app", 7, "deploys"], ["acme/app", 8, "merges"], ["acme/app", 9, "deploys"], ["other/app", 1, null]]);
  for (const [ref, why] of [[{ ...pull, number: 5 }, /not open/], [{ ...pull, head: "b".repeat(40) }, /new commits/], [{ ...pull, base: "next" }, /another branch/], [{ ...pull, number: 9 }, /not ready/], [{ ...pull, repo: "other/app", number: 1 }, /not ready/]] as const) await assert.rejects(merge(ref), (err) => (err as { status: number }).status === 409 && why.test((err as Error).message));
  await assert.rejects(mergePull(who, { pull, proof: yes({ ...pull, deleteBranch: false }) }, site), /not confirmed/);
  assert.deepEqual(asked, []);
});

test("what the launcher says is told and written down, and what is merged does not come back", async (ctx) => {
  let late!: (r: Response) => void;
  const fetched = ctx.mock.method(globalThis, "fetch", async () => github([node(7)]));
  await refreshPulls();
  answer = [409, { error: "it has conflicts" }];
  await assert.rejects(merge(pull), /it has conflicts/);
  assert.equal(log().action, "merge_failed");
  assert.equal(snapshot().pulls.length, 2);

  // GitHub was asked before the merge and answers after it
  fetched.mock.mockImplementation(() => new Promise<Response>((r) => (late = r)));
  const round = refreshPulls();
  while (!late) await new Promise((r) => setTimeout(r, 5));
  answer = [200, { merged: true, branch: "deleted" }];
  assert.deepEqual(await merge(pull), { merged: true, branch: "deleted" });
  assert.deepEqual(asked.at(-1), pull);
  assert.equal(log().action, "pull_merged");
  late(github([node(7)]));
  await round;
  assert.deepEqual(snapshot().pulls.map((p) => p.repo), ["other/app"]);
});
