// The files used before the database are taken in once, whole, and kept aside.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "holonet-db-"));
process.env.HOLONET_DATA_DIR = dir;
const { backupDb, db, transaction } = await import("../server/db.ts");

test("accounts, passkeys, sessions and the audit log move over, and a damaged file stops the move", () => {
  writeFileSync(join(dir, "users.json"), "{ torn");
  assert.throws(() => db());
  assert.ok(existsSync(join(dir, "users.json")));
});

test("the whole move", async () => {
  const key = { id: "k1", key: "AAA", counter: 3, name: "Chrome", createdAt: 5, lastUsed: null };
  writeFileSync(join(dir, "users.json"), JSON.stringify({ users: [{ name: "ana", hash: "scrypt$x", createdAt: 1, role: "owner", sessionsFrom: 2, passkeys: [key] }, { name: "bot", hash: "scrypt$y", createdAt: 3 }] }));
  writeFileSync(join(dir, "sessions.json"), JSON.stringify({ aa: { user: "ana", createdAt: 7, lastSeen: 8, device: "PC", how: "password" }, bb: { user: "gone", createdAt: 7, lastSeen: 8, device: "PC", how: "password" } }));
  writeFileSync(join(dir, "audit.jsonl"), '{"at":"2026-12-20T10:00:00.000Z","user":"ana","action":"login","how":"password"}\n{"at":"2026-12-2');
  const d = db();
  assert.deepEqual(d.prepare("SELECT name, role, sessions_from FROM users ORDER BY name").all().map((r) => ({ ...r })), [{ name: "ana", role: "owner", sessions_from: 2 }, { name: "bot", role: "agent", sessions_from: 0 }]);
  assert.equal(d.prepare("SELECT counter FROM passkeys WHERE user = 'ana'").get()!.counter, 3);
  assert.deepEqual(d.prepare("SELECT id FROM sessions").all().map((r) => r.id), ["aa"]);
  assert.deepEqual({ ...d.prepare("SELECT at, detail FROM audit").get() }, { at: Date.parse("2026-12-20T10:00:00.000Z"), detail: '{"how":"password"}' });
  for (const f of ["users.json", "sessions.json", "audit.jsonl"]) assert.ok(!existsSync(join(dir, f)) && existsSync(join(dir, `${f}.migrated`)), f);
  assert.throws(() => transaction((x) => {
    x.exec("DELETE FROM users");
    throw new Error("half way");
  }));
  backupDb();
  const copy = new DatabaseSync(join(dir, "holonet.backup.db"), { readOnly: true });
  assert.equal(copy.prepare("SELECT count(*) AS n FROM users").get()!.n, 2);
});
