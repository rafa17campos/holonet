// Accounts. Everything but the empty page, the login itself, the hooks (own
// token) and /healthz needs one.
//
// - Accounts are created on the server's machine only, with
//   `node server/auth.ts set-password <user>` (docker exec -it holonet ...),
//   never from the page. Passwords are stored as scrypt hashes.
// - An "owner" can do everything; an "agent" (the default) can look and mark
//   CVEs, but not change the settings.
// - A device can log in with a passkey instead. Adding one takes a one-time
//   code from `node server/auth.ts invite <user>`, so a stolen password is not
//   enough to leave a passkey behind.
// - A login gives an HttpOnly, Secure, SameSite=Strict cookie. People stay
//   logged in while they keep coming back (30 days, half a year at most);
//   agents for 12 hours. Only hashes of the sessions are kept; they survive restarts.
// - Failed logins slow every password login down (the server sits behind a
//   proxy, so there is no client address to count per); passkeys still work.
//   Logging in clears the failures of that account only.
// - Every login, failure and change goes to the audit log.
//
// All of it is in holonet.db, see db.ts.

import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import type { Account, PasskeyHere, Role } from "../shared/types.ts";
import { db, transaction } from "./db.ts";
import { challenge, checkNew, checkUse, type Passkey, type Site, type Purpose } from "./passkeys.ts";
import { readSources, sourcesKey, type TokenSources } from "./settings.ts";
import { mergeKey, readMerge, readTask, taskKey } from "./tasks.ts";
import { notify } from "./telegram.ts";

const COOKIE = "holonet_session";
const DAY = 86400_000;
/** How long a session lasts without being used, and at most. */
const LIFE: Record<Role, { idle: number; max: number }> = {
  owner: { idle: 30 * DAY, max: 180 * DAY },
  agent: { idle: 12 * 3600_000, max: 12 * 3600_000 },
};
const INVITE_MS = 10 * 60_000;
const INVITE_TRIES = 5;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const NAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;

interface User {
  name: string;
  hash: string;
  role: Role;
  /** Sessions opened before this are over (the password changed). */
  sessionsFrom: number;
  /** The one-time code to add a passkey, hashed. */
  invite: { hash: string; expires: number; tries: number } | null;
}

type Row = Record<string, string | number | null>;
const toUser = (r: Row): User => ({
  name: String(r.name),
  hash: String(r.hash),
  role: r.role === "owner" ? "owner" : "agent",
  sessionsFrom: Number(r.sessions_from),
  invite: r.invite_hash ? { hash: String(r.invite_hash), expires: Number(r.invite_expires), tries: Number(r.invite_tries) } : null,
});
const toPasskey = (r: Row): Passkey => ({
  id: String(r.id),
  rpId: r.rp_id === null ? null : String(r.rp_id),
  key: String(r.key),
  counter: Number(r.counter),
  name: String(r.name),
  createdAt: Number(r.created_at),
  lastUsed: r.last_used === null ? null : Number(r.last_used),
});

function findUser(name: string): User | null {
  const row = db().prepare("SELECT * FROM users WHERE name = ?").get(name) as Row | undefined;
  return row ? toUser(row) : null;
}
const passkeysOf = (name: string) => (db().prepare("SELECT * FROM passkeys WHERE user = ? ORDER BY created_at, id").all(name) as Row[]).map(toPasskey);

export const accountsExist = () => db().prepare("SELECT 1 FROM users LIMIT 1").get() !== undefined;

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
    db().prepare("INSERT INTO audit (at, user, action, detail) VALUES (?, ?, ?, ?)").run(Date.now(), user, action, JSON.stringify(detail));
  } catch (err) {
    console.error("audit log write failed:", err);
  }
}

// --- sessions -------------------------------------------------------------------

interface Session {
  user: string;
  createdAt: number;
  lastSeen: number;
  /** "Chrome · Android", to tell them apart in the list. */
  device: string;
  how: "password" | "passkey";
}

/** Sessions are kept by the hash of their token: the file is of no use to whoever reads it. */
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
const toSession = (r: Row): Session => ({
  user: String(r.user),
  createdAt: Number(r.created_at),
  lastSeen: Number(r.last_seen),
  device: String(r.device),
  how: r.how === "passkey" ? "passkey" : "password",
});
function findSession(id: string): Session | null {
  const row = db().prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row | undefined;
  return row ? toSession(row) : null;
}
const sessionsOf = (user: string) => (db().prepare("SELECT * FROM sessions WHERE user = ?").all(user) as Row[]).map((r) => ({ id: String(r.id), ...toSession(r) }));
const dropSession = (id: string) => db().prepare("DELETE FROM sessions WHERE id = ?").run(id).changes > 0;

function cookieToken(req: IncomingMessage): string | null {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=") || null;
  }
  return null;
}

function alive(s: Session, user: User | null, now = Date.now()): user is User {
  if (!user || s.createdAt < user.sessionsFrom) return false;
  const life = LIFE[user.role];
  return now - s.lastSeen < life.idle && now - s.createdAt < life.max;
}

export interface Who {
  user: string;
  role: Role;
  /** Hash of the session token. */
  session: string;
}

/** Who is asking, or null without a session that still counts. */
export function whoIs(req: IncomingMessage): Who | null {
  const token = cookieToken(req);
  if (!token) return null;
  const id = digest(token);
  const s = findSession(id);
  if (!s) return null;
  // read each time: a removed account or a new password ends its sessions at once
  const user = findUser(s.user);
  if (!alive(s, user)) {
    dropSession(id);
    return null;
  }
  const now = Date.now();
  if (now - s.lastSeen > 10 * 60_000) db().prepare("UPDATE sessions SET last_seen = ? WHERE id = ?").run(now, id);
  return { user: user.name, role: user.role, session: id };
}

const cookie = (value: string, maxAge: number) => `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(maxAge)}`;

/** Gives the browser its cookie again, so it lasts as long as the session does. */
export function renewCookie(req: IncomingMessage, res: ServerResponse, who: Who): void {
  const token = cookieToken(req);
  if (token) res.setHeader("Set-Cookie", cookie(token, LIFE[who.role].idle / 1000));
}

/** "Safari · iPhone" from a User-Agent: enough to recognise your own devices. */
export function deviceName(ua: string): string {
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\/|FxiOS/.test(ua) ? "Firefox" : /Chrome\/|CriOS/.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : ua.split(/[\/ ]/)[0].slice(0, 20) || "?";
  const system = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : /Linux/.test(ua) ? "Linux" : "";
  return [browser, system].filter(Boolean).join(" · ");
}

function openSession(req: IncomingMessage, res: ServerResponse, user: User, how: Session["how"], passkey: string | null = null): void {
  const now = Date.now();
  for (const s of sessionsOf(user.name)) if (!alive(s, user, now)) dropSession(s.id);
  const token = randomBytes(32).toString("base64url");
  const device = deviceName(String(req.headers["user-agent"] ?? ""));
  db().prepare("INSERT INTO sessions (id, user, created_at, last_seen, device, how, passkey) VALUES (?, ?, ?, ?, ?, ?, ?)").run(digest(token), user.name, now, now, device, how, passkey);
  res.setHeader("Set-Cookie", cookie(token, LIFE[user.role].idle / 1000));
  audit(user.name, "login", { how, device });
  failures.delete(user.name);
}

// --- login throttling ------------------------------------------------------------

/**
 * Per account, so that getting into one does not forget the tries at another.
 * All the names that do not exist share NOBODY, and all of them are halved at
 * once, without rounding each: names that counted apart would tell which are
 * real. That somebody got in can still be noticed: the wait gets shorter.
 */
const failures = new Map<string, { count: number; until: number }>();
const NOBODY = "";
const HALF_MS = 6 * 3600_000;
let halvedAt = 0;

/** Seconds to wait before the next attempt is even checked. */
export function loginWait(): number {
  const now = Date.now();
  const halves = Math.floor((now - halvedAt) / HALF_MS);
  if (halves > 0) {
    for (const f of failures.values()) f.count /= 2 ** halves;
    halvedAt += halves * HALF_MS;
  }
  return Math.max(0, ...[...failures.values()].map((f) => Math.ceil((f.until - now) / 1000)));
}

export async function login(name: string, password: string, req: IncomingMessage, res: ServerResponse): Promise<{ ok: true; user: string } | { ok: false; status: number; error: string; retryAfter?: number }> {
  const wait = loginWait();
  if (wait) return { ok: false, status: 429, error: "too many failed logins", retryAfter: wait };
  if (typeof name !== "string" || typeof password !== "string" || name.length > 32 || password.length > 256) {
    return { ok: false, status: 400, error: "user and password" };
  }
  const user = findUser(name.toLowerCase().trim());
  // Counted as a failure before checking it, which takes a while: attempts sent
  // all at once must not all get in before the first one fails.
  // 5 free tries, then 2, 4, 8… seconds, up to 15 minutes, for everyone
  const now = Date.now();
  const mine = failures.get(user?.name ?? NOBODY) ?? { count: 0, until: 0 };
  failures.set(user?.name ?? NOBODY, mine);
  mine.count++;
  const all = Math.floor([...failures.values()].reduce((n, f) => n + f.count, 0));
  if (all >= 5) mine.until = now + Math.min(15 * 60, 2 ** (all - 4)) * 1000;
  const good = await verify(password, user?.hash ?? DUMMY);
  if (!user || !good) {
    audit(null, "login_failed", { user: String(name).slice(0, 32) });
    return { ok: false, status: 401, error: "wrong user or password" };
  }
  openSession(req, res, user, "password");
  return { ok: true, user: user.name };
}

export function logout(req: IncomingMessage, res: ServerResponse): void {
  const token = cookieToken(req);
  if (token) {
    const s = findSession(digest(token));
    if (s && dropSession(digest(token))) audit(s.user, "logout");
  }
  res.setHeader("Set-Cookie", cookie("", 0));
}

// --- passkeys and devices ----------------------------------------------------------------

export const loginChallenge = (site: Site) => ({ challenge: challenge("login", site), rpId: site.rpId });

/** The passkey a signed answer claims to come from. */
function findPasskey(id: unknown): { user: User; passkey: Passkey } | null {
  const row = db().prepare("SELECT * FROM passkeys WHERE id = ?").get(String(id)) as Row | undefined;
  const user = row && findUser(String(row.user));
  return row && user ? { user, passkey: toPasskey(row) } : null;
}
/** After checkUse said yes, which proves the address too. */
const passkeyUsed = (id: string, counter: number, site: Site) => db().prepare("UPDATE passkeys SET counter = ?, last_used = ?, rp_id = ? WHERE id = ?").run(counter, Date.now(), site.rpId, id);

/** Passkey logins that fail are not slowed down, so only so many a minute are written down. */
const FAILURES_LOGGED = 20;
let failedPasskeys = { since: 0, count: 0 };
function auditFailedPasskey(user: string | null): void {
  const now = Date.now();
  if (now - failedPasskeys.since > 60_000) failedPasskeys = { since: now, count: 0 };
  if (++failedPasskeys.count > FAILURES_LOGGED) return;
  audit(null, "login_failed", { how: "passkey", ...(user ? { user } : {}), ...(failedPasskeys.count === FAILURES_LOGGED ? { more: "not logged for a minute" } : {}) });
}

export function passkeyLogin(body: Record<string, unknown>, site: Site, req: IncomingMessage, res: ServerResponse): string | null {
  const found = findPasskey(body.id);
  const counter = checkUse(body, found?.passkey, site);
  if (counter === null || !found) {
    auditFailedPasskey(found?.user.name ?? null);
    return null;
  }
  passkeyUsed(found.passkey.id, counter, site);
  openSession(req, res, found.user, "passkey", found.passkey.id);
  return found.user.name;
}

const codeHash = (code: string) => createHash("sha256").update(code.toUpperCase().replace(/[^A-Z0-9]/g, "")).digest("hex");

/** A new one-time code for this account; the one before stops working. */
function newInvite(user: string): { code: string; expires: number } {
  // no 0/O, 1/I/L: it is read off one screen and typed on another
  const ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const code = Array.from({ length: 10 }, () => ABC[randomInt(ABC.length)]).join("");
  const expires = Date.now() + INVITE_MS;
  db().prepare("UPDATE users SET invite_hash = ?, invite_expires = ?, invite_tries = 0 WHERE name = ?").run(codeHash(code), expires, user);
  return { code: `${code.slice(0, 5)}-${code.slice(5)}`, expires };
}

/** Is this the code `invite` printed? A few wrong ones and it is void. */
function inviteOk(user: User, code: unknown): boolean {
  const inv = user.invite;
  if (!inv || inv.expires < Date.now() || inv.tries >= INVITE_TRIES) return false;
  if (timingSafeEqual(Buffer.from(codeHash(String(code)), "hex"), Buffer.from(inv.hash, "hex"))) return true;
  db().prepare("UPDATE users SET invite_tries = invite_tries + 1 WHERE name = ?").run(user.name);
  audit(user.name, "passkey_code_wrong");
  return false;
}

/** What the browser needs to make a passkey, or null when the code is wrong. */
export function addChallenge(name: string, code: unknown, site: Site) {
  const user = findUser(name);
  if (!user || !inviteOk(user, code)) return null;
  return {
    challenge: challenge("add", site, name),
    rpId: site.rpId,
    // stable and says nothing about the person
    userId: createHash("sha256").update(`holonet:${name}`).digest("base64url"),
    user: name,
    exclude: passkeysOf(name).map((p) => p.id),
  };
}

export function addPasskey(name: string, body: Record<string, unknown>, site: Site, device: string): boolean {
  const user = findUser(name);
  if (!user || !inviteOk(user, body.code)) return false;
  const made = checkNew(body, site, name);
  if (!made || findPasskey(made.id)) return false;
  transaction((d) => {
    d.prepare("INSERT INTO passkeys (id, user, rp_id, key, counter, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(made.id, name, made.rpId, made.key, made.counter, device, Date.now());
    d.prepare("UPDATE users SET invite_hash = NULL WHERE name = ?").run(name);
  });
  audit(name, "passkey_added", { device });
  notify(`Holonet: passkey added to ${name} (${device}). If it was not you, remove it in Settings and change the password.`);
  return true;
}

/** The passkeys that may work at this address: made for it, or nobody knows yet for which. */
const usableAt = (keys: Passkey[], rpId: string) => keys.filter((p) => p.rpId === null || p.rpId === rpId);

/** Can this person confirm things at this address, and if not, where? */
export function passkeyHere(user: string, rpId: string): PasskeyHere {
  const keys = passkeysOf(user);
  return { address: rpId, usable: usableAt(keys, rpId).length > 0, elsewhere: [...new Set(keys.flatMap((p) => (p.rpId && p.rpId !== rpId ? [p.rpId] : [])))] };
}

/** Short name of a session or passkey in the page: enough to point at it. */
const short = (id: string) => id.slice(0, 16);

/** `rpId` is the address of the page asking. */
export function account(who: Who, rpId: string): Account {
  const user = findUser(who.user);
  return {
    user: who.user,
    role: who.role,
    sessions: sessionsOf(who.user)
      .filter((s) => alive(s, user))
      .map((s) => ({ id: short(s.id), device: s.device, how: s.how, createdAt: s.createdAt, lastSeen: s.id === who.session ? Date.now() : s.lastSeen, current: s.id === who.session }))
      .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeen - a.lastSeen),
    passkeys: passkeysOf(who.user).map((p) => ({ id: short(p.id), name: p.name, address: p.rpId, createdAt: p.createdAt, lastUsed: p.lastUsed })),
    passkeyHere: passkeyHere(who.user, rpId),
  };
}

/** What somebody logged in may confirm with a passkey, from the request. */
function actionOf(body: Record<string, unknown>): Purpose | null {
  if (body.for === "invite") return "invite";
  if (body.for === "launch") {
    const task = readTask(body.task);
    return task && `launch:${taskKey(task)}`;
  }
  if (body.for === "merge") {
    const pull = readMerge(body.pull);
    return pull && `merge:${mergeKey(pull)}`;
  }
  if (body.for === "sources") {
    const sources = readSources(body.sources);
    return sources && `sources:${sourcesKey(sources)}`;
  }
  return body.for === "remove" && typeof body.passkey === "string" && body.passkey.length <= 32 ? `remove:${body.passkey}` : null;
}

/** What the browser needs to confirm an action; `noPasskey` when there is nothing to do it with at this address. */
export function confirmChallenge(who: Who, body: Record<string, unknown>, site: Site): { challenge: string; rpId: string; allow: string[] } | { error: string; noPasskey?: true } {
  const action = actionOf(body);
  if (!action) return { error: "unknown action" };
  const keys = usableAt(passkeysOf(who.user), site.rpId);
  if (!keys.length) return { error: "this account has no passkey for this address", noPasskey: true };
  return { challenge: challenge(action, site, who.user), rpId: site.rpId, allow: keys.map((p) => p.id) };
}

/**
 * Was this very action confirmed with one of this person's passkeys? The
 * session alone is not enough.
 */
export function confirmed(who: Who, action: Purpose, proof: unknown, site: Site): boolean {
  const body = (typeof proof === "object" && proof !== null ? proof : {}) as Record<string, unknown>;
  const found = findPasskey(body.id);
  const mine = found?.user.name === who.user ? found.passkey : undefined;
  const counter = checkUse(body, mine, site, action, who.user);
  if (counter === null || !mine) {
    audit(who.user, "confirm_failed", { action });
    return false;
  }
  passkeyUsed(mine.id, counter, site);
  return true;
}

/** Sending stored tokens to other addresses, confirmed for those very addresses. */
export const sourcesConfirmed = (who: Who, sources: TokenSources, proof: unknown, site: Site) => confirmed(who, `sources:${sourcesKey(sources)}`, proof, site);

/** A code to add a passkey on another device, for who proves to have one already. */
export function inviteDevice(who: Who, proof: unknown, site: Site): { code: string; expires: number } | null {
  if (!confirmed(who, "invite", proof, site)) return null;
  audit(who.user, "passkey_invited", { via: "web" });
  return newInvite(who.user);
}

/** Takes a passkey away, confirmed with any of them (that one too), and closes the sessions it opened, except the one asking. */
export function removePasskey(who: Who, id: unknown, proof: unknown, site: Site): boolean {
  if (!confirmed(who, `remove:${String(id)}`, proof, site)) return false;
  const gone = passkeysOf(who.user).find((p) => short(p.id) === id);
  if (!gone) return false;
  db().prepare("DELETE FROM passkeys WHERE id = ?").run(gone.id);
  const closed = Number(db().prepare("DELETE FROM sessions WHERE passkey = ? AND id <> ?").run(gone.id, who.session).changes);
  audit(who.user, "passkey_removed", { device: gone.name, sessions: closed });
  notify(`Holonet: passkey removed from ${who.user} (${gone.name}).`);
  return true;
}

/** Closes one of your sessions, or all the others. */
export function forget(who: Who, what: { session?: unknown; others?: unknown }): void {
  if (what.session === undefined && what.others !== true) return;
  let n = 0;
  for (const { id } of sessionsOf(who.user)) if ((what.others === true ? id !== who.session : short(id) === what.session) && dropSession(id)) n++;
  audit(who.user, "sessions_closed", { n });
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

async function cli(args: string[]): Promise<number> {
  const [cmd, rawName] = args;
  const name = String(rawName ?? "").toLowerCase();
  if (cmd === "list") {
    const rows = db().prepare("SELECT name, role, created_at, (SELECT count(*) FROM passkeys WHERE user = users.name) AS passkeys FROM users ORDER BY name").all();
    for (const u of rows) console.log(`${u.name}\t${u.role}\t${u.passkeys} passkeys\tsince ${new Date(Number(u.created_at)).toISOString().slice(0, 10)}`);
    return 0;
  }
  if (!["set-password", "set-role", "invite", "remove"].includes(cmd) || !NAME_RE.test(name)) {
    console.error("usage: node server/auth.ts set-password <user> | set-role <user> owner|agent | invite <user> | remove <user> | list\n(user: 2-32 of a-z 0-9 . _ -)");
    return 2;
  }
  if (cmd === "remove") {
    if (!db().prepare("DELETE FROM users WHERE name = ?").run(name).changes) {
      console.error(`no user ${name}`);
      return 1;
    }
    audit(null, "account_removed", { account: name, via: "cli" });
    console.log(`removed ${name}`);
    return 0;
  }
  if (cmd === "set-role" || cmd === "invite") {
    if (!findUser(name)) {
      console.error(`no user ${name}`);
      return 1;
    }
    if (cmd === "set-role") {
      const role = args[2];
      if (role !== "owner" && role !== "agent") {
        console.error("the role is owner or agent");
        return 2;
      }
      db().prepare("UPDATE users SET role = ? WHERE name = ?").run(role, name);
      audit(null, "role_changed", { account: name, role, via: "cli" });
      console.log(`${name} is now ${role}`);
      return 0;
    }
    const { code } = newInvite(name);
    audit(null, "passkey_invited", { account: name, via: "cli" });
    console.log(`code to add a passkey for ${name}: ${code}\n(one use, 10 minutes: log in on that device, then Settings > Add a passkey)`);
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
  const existing = findUser(name);
  if (existing) db().prepare("UPDATE users SET hash = ?, sessions_from = ? WHERE name = ?").run(hash, Date.now(), name);
  else db().prepare("INSERT INTO users (name, hash, role, created_at) VALUES (?, ?, ?, ?)").run(name, hash, accountsExist() ? "agent" : "owner", Date.now());
  audit(null, existing ? "password_changed" : "account_created", { account: name, via: "cli" });
  console.log(`${existing ? "password changed for" : "created"} ${name}`);
  return 0;
}

if (import.meta.main) process.exit(await cli(process.argv.slice(2)));
