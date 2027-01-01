// holonet.db (SQLite, built into Node): accounts, passkeys, sessions, the
// audit log, the tasks given to Claude, the merges asked for, the image each
// container last ran and what was put off. What must not be lost half-written
// and is worth asking about lives here; metrics stay in Prometheus and the
// settings in settings.json, which is meant to be read and edited by hand.
//
// The server and the command line (docker exec … node server/auth.ts) open the
// same file, so every change is one small statement or transaction.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { CONFIG } from "./config.ts";

/** Each entry takes the database one version up; never edit one that has shipped. */
const MIGRATIONS = [
  `CREATE TABLE users (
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
   CREATE TABLE audit (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, user TEXT, action TEXT NOT NULL, detail TEXT NOT NULL) STRICT;
   CREATE INDEX audit_at ON audit (at);
   CREATE TABLE jobs (
     id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, user TEXT NOT NULL, kind TEXT NOT NULL, subject TEXT NOT NULL,
     facts TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('starting', 'open', 'failed', 'closed')),
     session TEXT, error TEXT, closed_at INTEGER
   ) STRICT;`,
  // the image each container ran when last seen (images.ts); what was put off (snooze.ts)
  `CREATE TABLE images (
     host TEXT NOT NULL, name TEXT NOT NULL, tag TEXT NOT NULL, image TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (host, name)
   ) STRICT;
   CREATE TABLE snoozes (
     key TEXT PRIMARY KEY, until INTEGER, version TEXT, reason TEXT NOT NULL, user TEXT NOT NULL, at INTEGER NOT NULL
   ) STRICT;`,
  // the address each passkey is for; the ones made before say it when they are next used
  `ALTER TABLE passkeys ADD COLUMN rp_id TEXT;`,
  // the passkey that opened each session: without it, its sessions go too
  `ALTER TABLE sessions ADD COLUMN passkey TEXT;`,
  // merges asked of the launcher. settle_at, in both: the launcher did not say how it went, and by
  // then it will have happened or not; what is known for sure has none. sure: that can be relied on
  `CREATE TABLE merges (
     id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, user TEXT NOT NULL, ref TEXT NOT NULL, title TEXT NOT NULL, url TEXT NOT NULL,
     status TEXT NOT NULL CHECK (status IN ('asked', 'merged', 'failed', 'unknown')),
     branch TEXT, error TEXT, settle_at INTEGER, sure INTEGER NOT NULL
   ) STRICT;
   ALTER TABLE jobs ADD COLUMN settle_at INTEGER;`,
  // the backups, disks, keys… last seen in Prometheus (health.ts): one that goes missing is missed after a restart too
  `CREATE TABLE health (id TEXT PRIMARY KEY, item TEXT NOT NULL, seen_at INTEGER NOT NULL) STRICT;`,
];

let open: { path: string; db: DatabaseSync } | null = null;

export function db(): DatabaseSync {
  const path = join(CONFIG.dataDir, "holonet.db");
  if (open?.path === path) return open.db;
  mkdirSync(CONFIG.dataDir, { recursive: true });
  const fresh = new DatabaseSync(path, { timeout: 5000 });
  chmodSync(path, 0o600);
  fresh.exec("PRAGMA foreign_keys = ON");
  try {
    migrate(fresh);
  } catch (err) {
    fresh.close();
    throw err;
  }
  open = { path, db: fresh };
  return fresh;
}

/** Runs `fn` as one change: all of it, or nothing. */
export function transaction<T>(fn: (d: DatabaseSync) => T, d = db()): T {
  d.exec("BEGIN IMMEDIATE");
  try {
    const out = fn(d);
    d.exec("COMMIT");
    return out;
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }
}

const version = (d: DatabaseSync) => Number(d.prepare("PRAGMA user_version").get()!.user_version);

function migrate(d: DatabaseSync): void {
  if (version(d) >= MIGRATIONS.length) return;
  const taken = transaction(() => {
    // somebody else may have got here first
    const from = version(d);
    for (let v = from; v < MIGRATIONS.length; v++) d.exec(`${MIGRATIONS[v]}\nPRAGMA user_version = ${v + 1};`);
    return from === 0 ? importFiles(d) : [];
  }, d);
  for (const file of taken) renameSync(file, `${file}.migrated`);
}

interface OldUser {
  name: string;
  hash: string;
  createdAt: number;
  role?: string;
  sessionsFrom?: number;
  passkeys?: { id: string; key: string; counter: number; name: string; createdAt: number; lastUsed: number | null }[];
}

/** Takes in the JSON files used before the database; says which ones it read. */
function importFiles(d: DatabaseSync): string[] {
  const [users, sessions, audit] = ["users.json", "sessions.json", "audit.jsonl"].map((f) => join(CONFIG.dataDir, f));
  const taken: string[] = [];
  if (existsSync(users)) {
    // a damaged file must stop here: an empty list would leave everybody out
    const doc = JSON.parse(readFileSync(users, "utf8")) as { users: OldUser[] };
    const user = d.prepare("INSERT INTO users (name, hash, role, created_at, sessions_from) VALUES (?, ?, ?, ?, ?)");
    const key = d.prepare("INSERT INTO passkeys (id, user, key, counter, name, created_at, last_used) VALUES (?, ?, ?, ?, ?, ?, ?)");
    for (const u of doc.users) {
      user.run(u.name, u.hash, u.role === "owner" ? "owner" : "agent", u.createdAt, u.sessionsFrom ?? 0);
      for (const p of u.passkeys ?? []) key.run(p.id, u.name, p.key, p.counter, p.name, p.createdAt, p.lastUsed);
    }
    taken.push(users);
  }
  if (existsSync(sessions)) {
    const known = new Set(d.prepare("SELECT name FROM users").all().map((r) => r.name));
    const add = d.prepare("INSERT INTO sessions (id, user, created_at, last_seen, device, how) VALUES (?, ?, ?, ?, ?, ?)");
    const doc = JSON.parse(readFileSync(sessions, "utf8")) as Record<string, { user: string; createdAt: number; lastSeen: number; device: string; how: string }>;
    for (const [id, s] of Object.entries(doc)) if (known.has(s.user)) add.run(id, s.user, s.createdAt, s.lastSeen, s.device, s.how);
    taken.push(sessions);
  }
  if (existsSync(audit)) {
    const add = d.prepare("INSERT INTO audit (at, user, action, detail) VALUES (?, ?, ?, ?)");
    for (const line of readFileSync(audit, "utf8").split("\n")) {
      try {
        const { at, user, action, ...detail } = JSON.parse(line) as { at: string; user: string | null; action: string };
        add.run(Date.parse(at), user, action, JSON.stringify(detail));
      } catch {
        // blank or torn line
      }
    }
    taken.push(audit);
  }
  return taken;
}

/** A whole copy next to the database: a backup that copies the live file could catch it mid-change. */
export function backupDb(): void {
  const to = join(CONFIG.dataDir, "holonet.backup.db");
  const tmp = `${to}.tmp`;
  rmSync(tmp, { force: true });
  db().prepare("VACUUM INTO ?").run(tmp);
  chmodSync(tmp, 0o600);
  renameSync(tmp, to);
}
