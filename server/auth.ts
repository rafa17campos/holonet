// Accounts for the actions that change something (settings, "not applicable"
// marks). Looking stays open: holonet only lives on the private network.
//
// - Accounts are created on the server's machine only, with
//   `node server/auth.ts set-password <user>` (docker exec -it holonet ...),
//   never from the page. Passwords are stored as scrypt hashes in users.json.
// - A login gives an HttpOnly, Secure, SameSite=Strict cookie for 12 hours.
//   Sessions live in memory: a restart logs everyone out.
// - Failed logins slow every login down (the server sits behind a proxy, so
//   there is no client address to count per).
// - Every login, failure and change is appended to audit.jsonl.

import { appendFileSync, chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { CONFIG } from "./config.ts";

const COOKIE = "holonet_session";
const SESSION_MS = 12 * 3600_000;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const NAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;

interface User {
  name: string;
  hash: string;
  createdAt: number;
}

const usersFile = () => join(CONFIG.dataDir, "users.json");
const auditFile = () => join(CONFIG.dataDir, "audit.jsonl");

function users(): User[] {
  try {
    const doc = JSON.parse(readFileSync(usersFile(), "utf8")) as { users?: User[] };
    return Array.isArray(doc.users) ? doc.users : [];
  } catch {
    return [];
  }
}

export const accountsExist = () => users().length > 0;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize("NFC"), salt, 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

// an unknown user costs the same scrypt as a known one
const DUMMY = `scrypt$${SCRYPT.N}$8$1$${Buffer.alloc(16).toString("base64")}$${Buffer.alloc(32).toString("base64")}`;

async function verify(password: string, stored: string): Promise<boolean> {
  const [kind, , , , salt, key] = stored.split("$");
  if (kind !== "scrypt" || !salt || !key) return false;
  const want = Buffer.from(key, "base64");
  const got = await derive(password, Buffer.from(salt, "base64"));
  return got.length === want.length && timingSafeEqual(got, want);
}

export function audit(user: string | null, action: string, detail: Record<string, unknown> = {}): void {
  try {
    appendFileSync(auditFile(), JSON.stringify({ at: new Date().toISOString(), user, action, ...detail }) + "\n", { mode: 0o600 });
  } catch (err) {
    console.error("audit log write failed:", err);
  }
}

// --- sessions -------------------------------------------------------------------

const sessions = new Map<string, { user: string; expires: number }>();
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

function cookieToken(req: IncomingMessage): string | null {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=") || null;
  }
  return null;
}

/** The logged-in user of this request, or null. */
export function sessionUser(req: IncomingMessage): string | null {
  const token = cookieToken(req);
  if (!token) return null;
  const s = sessions.get(digest(token));
  if (!s) return null;
  if (s.expires < Date.now()) {
    sessions.delete(digest(token));
    return null;
  }
  // an account removed from users.json loses its sessions too
  if (!users().some((u) => u.name === s.user)) return null;
  return s.user;
}

const cookie = (value: string, maxAge: number) => `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

// --- login throttling ------------------------------------------------------------

let failures = 0;
let lockedUntil = 0;

/** Seconds to wait before the next attempt is even checked. */
export function loginWait(): number {
  return Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000));
}

export async function login(name: string, password: string, res: ServerResponse): Promise<{ ok: true; user: string } | { ok: false; status: number; error: string; retryAfter?: number }> {
  const wait = loginWait();
  if (wait) return { ok: false, status: 429, error: "too many failed logins", retryAfter: wait };
  if (typeof name !== "string" || typeof password !== "string" || name.length > 32 || password.length > 256) {
    return { ok: false, status: 400, error: "user and password" };
  }
  const user = users().find((u) => u.name === name.toLowerCase().trim());
  const good = await verify(password, user?.hash ?? DUMMY);
  if (!user || !good) {
    failures++;
    // 5 free tries, then 2, 4, 8… seconds, up to 15 minutes, for everyone
    if (failures >= 5) lockedUntil = Date.now() + Math.min(15 * 60, 2 ** (failures - 4)) * 1000;
    audit(null, "login_failed", { user: String(name).slice(0, 32) });
    return { ok: false, status: 401, error: "wrong user or password" };
  }
  failures = 0;
  lockedUntil = 0;
  const token = randomBytes(32).toString("base64url");
  sessions.set(digest(token), { user: user.name, expires: Date.now() + SESSION_MS });
  for (const [k, s] of sessions) if (s.expires < Date.now()) sessions.delete(k);
  res.setHeader("Set-Cookie", cookie(token, SESSION_MS / 1000));
  audit(user.name, "login");
  return { ok: true, user: user.name };
}

export function logout(req: IncomingMessage, res: ServerResponse): void {
  const token = cookieToken(req);
  if (token) {
    const s = sessions.get(digest(token));
    sessions.delete(digest(token));
    if (s) audit(s.user, "logout");
  }
  res.setHeader("Set-Cookie", cookie("", 0));
}

// --- command line: accounts are only made on the server's machine ----------------------

async function readPassword(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    // piped: the first line
    let data = "";
    for await (const chunk of stdin) data += chunk;
    return data.split("\n")[0] ?? "";
  }
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve) => {
    let value = "";
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        }
        if (c === "\u0003") process.exit(130);
        if (c === "\u007f") value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on("data", onData);
  });
}

function saveUsers(list: User[]): void {
  const file = usersFile();
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify({ users: list }, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

async function cli(args: string[]): Promise<number> {
  const [cmd, rawName] = args;
  const name = String(rawName ?? "").toLowerCase();
  if (cmd === "list") {
    for (const u of users()) console.log(`${u.name}\tsince ${new Date(u.createdAt).toISOString().slice(0, 10)}`);
    return 0;
  }
  if ((cmd !== "set-password" && cmd !== "remove") || !NAME_RE.test(name)) {
    console.error("usage: node server/auth.ts set-password <user> | remove <user> | list\n(user: 2-32 of a-z 0-9 . _ -)");
    return 2;
  }
  const list = users();
  if (cmd === "remove") {
    const kept = list.filter((u) => u.name !== name);
    if (kept.length === list.length) {
      console.error(`no user ${name}`);
      return 1;
    }
    saveUsers(kept);
    audit(null, "account_removed", { account: name, via: "cli" });
    console.log(`removed ${name}`);
    return 0;
  }
  const password = await readPassword(`password for ${name}: `);
  if (password.length < 8) {
    console.error("at least 8 characters");
    return 1;
  }
  if (process.stdin.isTTY && (await readPassword("again: ")) !== password) {
    console.error("they do not match");
    return 1;
  }
  const hash = await hashPassword(password);
  const existing = list.find((u) => u.name === name);
  saveUsers(existing ? list.map((u) => (u.name === name ? { ...u, hash } : u)) : [...list, { name, hash, createdAt: Date.now() }]);
  audit(null, existing ? "password_changed" : "account_created", { account: name, via: "cli" });
  console.log(`${existing ? "password changed for" : "created"} ${name}${existsSync(usersFile()) ? ` (${usersFile()})` : ""}`);
  return 0;
}

if (import.meta.main) process.exit(await cli(process.argv.slice(2)));
