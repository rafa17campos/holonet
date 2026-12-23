// Accounts. Everything but the empty page, the login itself, the hooks (own
// token) and /healthz needs one.
//
// - Accounts are created on the server's machine only, with
//   `node server/auth.ts set-password <user>` (docker exec -it holonet ...),
//   never from the page. Passwords are stored as scrypt hashes in users.json.
// - An "owner" can do everything; an "agent" (the default) can look and mark
//   CVEs, but not change the settings.
// - A device can log in with a passkey instead. Adding one takes a one-time
//   code from `node server/auth.ts invite <user>`, so a stolen password is not
//   enough to leave a passkey behind.
// - A login gives an HttpOnly, Secure, SameSite=Strict cookie. People stay
//   logged in while they keep coming back (30 days, half a year at most);
//   agents for 12 hours. sessions.json keeps only hashes, and survives restarts.
// - Failed logins slow every password login down (the server sits behind a
//   proxy, so there is no client address to count per); passkeys still work.
// - Every login, failure and change is appended to audit.jsonl.

import { appendFileSync, chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import type { Account, Role } from "../shared/types.ts";
import { CONFIG } from "./config.ts";
import { challenge, checkNew, checkUse, type Passkey, type Site, type Purpose } from "./passkeys.ts";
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
  createdAt: number;
  role?: Role;
  /** Sessions opened before this are over (the password changed). */
  sessionsFrom?: number;
  passkeys?: Passkey[];
  /** The one-time code to add a passkey, hashed. */
  invite?: { hash: string; expires: number; tries: number };
}

/** Accounts from before roles existed are agents until told otherwise. */
const roleOf = (u: User): Role => (u.role === "owner" ? "owner" : "agent");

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

interface Session {
  user: string;
  createdAt: number;
  lastSeen: number;
  /** "Chrome · Android", to tell them apart in the list. */
  device: string;
  how: "password" | "passkey";
}

const sessionsFile = () => join(CONFIG.dataDir, "sessions.json");
/** By the hash of its token: the file is of no use to whoever reads it. */
const sessions = new Map<string, Session>();
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export function loadSessions(): void {
  sessions.clear();
  try {
    const doc = JSON.parse(readFileSync(sessionsFile(), "utf8")) as Record<string, Session>;
    for (const [k, v] of Object.entries(doc)) sessions.set(k, v);
  } catch {
    // none yet
  }
}

function saveSessions(): void {
  try {
    writeSafely(sessionsFile(), Object.fromEntries(sessions));
  } catch (err) {
    console.error("sessions.json write failed:", err);
  }
}

function writeSafely(file: string, doc: unknown): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

function cookieToken(req: IncomingMessage): string | null {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=") || null;
  }
  return null;
}

function alive(s: Session, user: User | undefined, now = Date.now()): user is User {
  if (!user || s.createdAt < (user.sessionsFrom ?? 0)) return false;
  const life = LIFE[roleOf(user)];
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
  const s = sessions.get(id);
  if (!s) return null;
  // read each time: a removed account or a new password ends its sessions at once
  const user = users().find((u) => u.name === s.user);
  if (!alive(s, user)) {
    sessions.delete(id);
    saveSessions();
    return null;
  }
  const now = Date.now();
  if (now - s.lastSeen > 10 * 60_000) {
    s.lastSeen = now;
    saveSessions();
  }
  return { user: user.name, role: roleOf(user), session: id };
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

function openSession(req: IncomingMessage, res: ServerResponse, user: User, how: Session["how"]): void {
  const now = Date.now();
  const all = users();
  for (const [k, s] of sessions) if (!alive(s, all.find((u) => u.name === s.user), now)) sessions.delete(k);
  const token = randomBytes(32).toString("base64url");
  const device = deviceName(String(req.headers["user-agent"] ?? ""));
  sessions.set(digest(token), { user: user.name, createdAt: now, lastSeen: now, device, how });
  saveSessions();
  res.setHeader("Set-Cookie", cookie(token, LIFE[roleOf(user)].idle / 1000));
  audit(user.name, "login", { how, device });
}

// --- login throttling ------------------------------------------------------------

let failures = 0;
let lockedUntil = 0;

/** Seconds to wait before the next attempt is even checked. */
export function loginWait(): number {
  return Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000));
}

export async function login(name: string, password: string, req: IncomingMessage, res: ServerResponse): Promise<{ ok: true; user: string } | { ok: false; status: number; error: string; retryAfter?: number }> {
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
  openSession(req, res, user, "password");
  return { ok: true, user: user.name };
}

export function logout(req: IncomingMessage, res: ServerResponse): void {
  const token = cookieToken(req);
  if (token) {
    const s = sessions.get(digest(token));
    if (sessions.delete(digest(token))) saveSessions();
    if (s) audit(s.user, "logout");
  }
  res.setHeader("Set-Cookie", cookie("", 0));
}

// --- passkeys and devices ----------------------------------------------------------------

export const loginChallenge = (site: Site) => ({ challenge: challenge("login", site), rpId: site.rpId });

export function passkeyLogin(body: Record<string, unknown>, site: Site, req: IncomingMessage, res: ServerResponse): string | null {
  const list = users();
  const user = list.find((u) => u.passkeys?.some((p) => p.id === body.id));
  const passkey = user?.passkeys?.find((p) => p.id === body.id);
  const counter = checkUse(body, passkey, site);
  if (counter === null || !user || !passkey) {
    audit(null, "login_failed", { how: "passkey", ...(user ? { user: user.name } : {}) });
    return null;
  }
  passkey.counter = counter;
  passkey.lastUsed = Date.now();
  saveUsers(list);
  openSession(req, res, user, "passkey");
  return user.name;
}

const codeHash = (code: string) => createHash("sha256").update(code.toUpperCase().replace(/[^A-Z0-9]/g, "")).digest("hex");

/** A new one-time code for this account; the one before stops working. */
function newInvite(user: User): string {
  // no 0/O, 1/I/L: it is read off one screen and typed on another
  const ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const code = Array.from({ length: 10 }, () => ABC[randomInt(ABC.length)]).join("");
  user.invite = { hash: codeHash(code), expires: Date.now() + INVITE_MS, tries: 0 };
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

/** Is this the code `invite` printed? A few wrong ones and it is void. */
function inviteOk(user: User, code: unknown, list: User[]): boolean {
  const inv = user.invite;
  if (!inv || inv.expires < Date.now() || inv.tries >= INVITE_TRIES) return false;
  if (timingSafeEqual(Buffer.from(codeHash(String(code)), "hex"), Buffer.from(inv.hash, "hex"))) return true;
  inv.tries++;
  saveUsers(list);
  audit(user.name, "passkey_code_wrong");
  return false;
}

/** What the browser needs to make a passkey, or null when the code is wrong. */
export function addChallenge(name: string, code: unknown, site: Site) {
  const list = users();
  const user = list.find((u) => u.name === name);
  if (!user || !inviteOk(user, code, list)) return null;
  return {
    challenge: challenge("add", site, name),
    rpId: site.rpId,
    // stable and says nothing about the person
    userId: createHash("sha256").update(`holonet:${name}`).digest("base64url"),
    user: name,
    exclude: (user.passkeys ?? []).map((p) => p.id),
  };
}

export function addPasskey(name: string, body: Record<string, unknown>, site: Site, device: string): boolean {
  const list = users();
  const user = list.find((u) => u.name === name);
  if (!user || !inviteOk(user, body.code, list)) return false;
  const made = checkNew(body, site, name);
  if (!made || list.some((u) => u.passkeys?.some((p) => p.id === made.id))) return false;
  user.passkeys = [...(user.passkeys ?? []), { ...made, name: device, createdAt: Date.now(), lastUsed: null }];
  delete user.invite;
  saveUsers(list);
  audit(name, "passkey_added", { device });
  notify(`Holonet: passkey added to ${name} (${device}). If it was not you, remove it in Settings and change the password.`);
  return true;
}

/** Short name of a session or passkey in the page: enough to point at it. */
const short = (id: string) => id.slice(0, 16);

export function account(who: Who): Account {
  const user = users().find((u) => u.name === who.user);
  return {
    user: who.user,
    role: who.role,
    sessions: [...sessions]
      .filter(([, s]) => s.user === who.user && alive(s, user))
      .map(([id, s]) => ({ id: short(id), device: s.device, how: s.how, createdAt: s.createdAt, lastSeen: id === who.session ? Date.now() : s.lastSeen, current: id === who.session }))
      .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeen - a.lastSeen),
    passkeys: (user?.passkeys ?? []).map((p) => ({ id: short(p.id), name: p.name, createdAt: p.createdAt, lastUsed: p.lastUsed })),
  };
}

/** What somebody logged in may confirm with a passkey, from the request. */
function actionOf(body: Record<string, unknown>): Purpose | null {
  if (body.for === "invite") return "invite";
  return body.for === "remove" && typeof body.passkey === "string" && body.passkey.length <= 32 ? `remove:${body.passkey}` : null;
}

/** What the browser needs to confirm an action, or null without a passkey to do it with. */
export function confirmChallenge(who: Who, body: Record<string, unknown>, site: Site) {
  const action = actionOf(body);
  const keys = users().find((u) => u.name === who.user)?.passkeys ?? [];
  return action && keys.length ? { challenge: challenge(action, site, who.user), rpId: site.rpId, allow: keys.map((p) => p.id) } : null;
}

/** Was this very action confirmed with one of this person's passkeys? The session alone is not enough. */
function confirmed(who: Who, action: Purpose, proof: unknown, site: Site, list: User[]): User | null {
  const body = (typeof proof === "object" && proof !== null ? proof : {}) as Record<string, unknown>;
  const user = list.find((u) => u.name === who.user);
  const passkey = user?.passkeys?.find((p) => p.id === body.id);
  const counter = checkUse(body, passkey, site, action, who.user);
  if (counter === null || !user || !passkey) {
    audit(who.user, "confirm_failed", { action });
    return null;
  }
  passkey.counter = counter;
  passkey.lastUsed = Date.now();
  return user;
}

/** A code to add a passkey on another device, for who proves to have one already. */
export function inviteDevice(who: Who, proof: unknown, site: Site): { code: string; expires: number } | null {
  const list = users();
  const user = confirmed(who, "invite", proof, site, list);
  if (!user) return null;
  const code = newInvite(user);
  saveUsers(list);
  audit(who.user, "passkey_invited", { via: "web" });
  return { code, expires: user.invite!.expires };
}

/** Takes a passkey away, confirmed with any of them (that one too). */
export function removePasskey(who: Who, id: unknown, proof: unknown, site: Site): boolean {
  const list = users();
  const user = confirmed(who, `remove:${String(id)}`, proof, site, list);
  const gone = user?.passkeys?.find((p) => short(p.id) === id);
  if (!user || !gone) return false;
  user.passkeys = user.passkeys!.filter((p) => p !== gone);
  saveUsers(list);
  audit(who.user, "passkey_removed", { device: gone.name });
  notify(`Holonet: passkey removed from ${who.user} (${gone.name}).`);
  return true;
}

/** Closes one of your sessions, or all the others. */
export function forget(who: Who, what: { session?: unknown; others?: unknown }): void {
  if (what.session !== undefined || what.others === true) {
    let n = 0;
    for (const [id, s] of sessions) {
      if (s.user !== who.user || (what.others === true ? id === who.session : short(id) !== what.session)) continue;
      sessions.delete(id);
      n++;
    }
    saveSessions();
    audit(who.user, "sessions_closed", { n });
  }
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
  writeSafely(usersFile(), { users: list });
}

async function cli(args: string[]): Promise<number> {
  const [cmd, rawName] = args;
  const name = String(rawName ?? "").toLowerCase();
  if (cmd === "list") {
    for (const u of users()) console.log(`${u.name}\t${roleOf(u)}\t${u.passkeys?.length ?? 0} passkeys\tsince ${new Date(u.createdAt).toISOString().slice(0, 10)}`);
    return 0;
  }
  if (!["set-password", "set-role", "invite", "remove"].includes(cmd) || !NAME_RE.test(name)) {
    console.error("usage: node server/auth.ts set-password <user> | set-role <user> owner|agent | invite <user> | remove <user> | list\n(user: 2-32 of a-z 0-9 . _ -)");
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
  if (cmd === "set-role" || cmd === "invite") {
    const user = list.find((u) => u.name === name);
    if (!user) {
      console.error(`no user ${name}`);
      return 1;
    }
    if (cmd === "set-role") {
      const role = args[2];
      if (role !== "owner" && role !== "agent") {
        console.error("the role is owner or agent");
        return 2;
      }
      user.role = role;
      saveUsers(list);
      audit(null, "role_changed", { account: name, role, via: "cli" });
      console.log(`${name} is now ${role}`);
      return 0;
    }
    const code = newInvite(user);
    saveUsers(list);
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
  const existing = list.find((u) => u.name === name);
  saveUsers(existing ? list.map((u) => (u.name === name ? { ...u, hash, sessionsFrom: Date.now() } : u)) : [...list, { name, hash, createdAt: Date.now(), role: list.length ? "agent" : "owner" }]);
  audit(null, existing ? "password_changed" : "account_created", { account: name, via: "cli" });
  console.log(`${existing ? "password changed for" : "created"} ${name}${existsSync(usersFile()) ? ` (${usersFile()})` : ""}`);
  return 0;
}

if (import.meta.main) process.exit(await cli(process.argv.slice(2)));
