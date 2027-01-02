// The files used before the database are taken in once, whole, and kept aside.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "holonet-db-"));
process.env.HOLONET_DATA_DIR = dir;
const { CONFIG } = await import("../server/config.ts");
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

test("passkeys of a database from before their address was kept stay, with none", () => {
  const old = mkdtempSync(join(tmpdir(), "holonet-db-v2-"));
  const v2 = new DatabaseSync(join(old, "holonet.db"));
  v2.exec(`CREATE TABLE users (
      name TEXT PRIMARY KEY, hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner', 'agent')),
      created_at INTEGER NOT NULL, sessions_from INTEGER NOT NULL DEFAULT 0,
      invite_hash TEXT, invite_expires INTEGER NOT NULL DEFAULT 0, invite_tries INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE passkeys (
      id TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users (name) ON DELETE CASCADE,
      key TEXT NOT NULL, counter INTEGER NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL, last_used INTEGER
    ) STRICT;
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users (name) ON DELETE CASCADE,
      created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, device TEXT NOT NULL, how TEXT NOT NULL
    ) STRICT;
    CREATE TABLE jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, user TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL,
      facts TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('starting', 'open', 'failed', 'closed')),
      session TEXT, error TEXT, closed_at INTEGER
    ) STRICT;
    INSERT INTO users (name, hash, role, created_at) VALUES ('ana', 'scrypt$x', 'owner', 1);
    INSERT INTO passkeys VALUES ('k1', 'ana', 'AAA', 3, 'Chrome', 5, 6);
    PRAGMA user_version = 2;`);
  v2.close();
  CONFIG.dataDir = old;
  assert.deepEqual({ ...db().prepare("SELECT * FROM passkeys").get() }, { id: "k1", user: "ana", key: "AAA", counter: 3, name: "Chrome", created_at: 5, last_used: 6, rp_id: null });
  assert.equal(db().prepare("PRAGMA user_version").get()!.user_version, 6);
});
