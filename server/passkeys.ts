// Passkeys (WebAuthn), checked with Node's own crypto. Only what holonet
// needs: no attestation (we do not care who made the key), ES256 and RS256,
// and always with user verification (fingerprint, face or device PIN).

import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";

export interface Passkey {
  /** Credential id, base64url. */
  id: string;
  /** The address it was made for and only works at; null until known (made before this was kept, and not used since). */
  rpId: string | null;
  /** Public key, SPKI DER in base64. */
  key: string;
  counter: number;
  name: string;
  createdAt: number;
  lastUsed: number | null;
}

/** Where the page asking runs: "https://holonet.example.org". */
export interface Site {
  origin: string;
  rpId: string;
}

const TTL_MS = 5 * 60_000;
/** "invite", "remove:<passkey>", "launch:<task>", "merge:<pull request>" and "sources:<urls>" confirm one action of somebody already logged in. */
export type Purpose = "login" | "add" | "invite" | `remove:${string}` | `launch:${string}` | `merge:${string}` | `sources:${string}`;

// A challenge carries its own proof that we made it, so nothing is kept for the
// ones nobody answers: anybody can ask for a login challenge, as often as they like.
const SECRET = randomBytes(32);
const NONCE = 16;
const TIME = 6;
/** Challenges that were already used, until they would have expired anyway. */
const spent = new Map<string, number>();

const seal = (head: Buffer, purpose: Purpose, origin: string, user: string | null) =>
  createHmac("sha256", SECRET).update(head).update(JSON.stringify([purpose, origin, user])).digest();

/** A one-time challenge, bound to what it is for, to the page and (once logged in) to the user. */
export function challenge(purpose: Purpose, site: Site, user: string | null = null): string {
  const head = Buffer.alloc(NONCE + TIME);
  randomBytes(NONCE).copy(head);
  head.writeUIntBE(Date.now() + TTL_MS, NONCE, TIME);
  return Buffer.concat([head, seal(head, purpose, site.origin, user)]).toString("base64url");
}

/** Did we give this challenge for exactly this, not long ago, and is it unused? */
function challengeOk(value: string, purpose: Purpose, site: Site, user: string | null): boolean {
  const raw = Buffer.from(value, "base64url");
  // written any other way it would not be found among the spent ones
  if (raw.length !== NONCE + TIME + 32 || raw.toString("base64url") !== value || spent.has(value)) return false;
  const head = raw.subarray(0, NONCE + TIME);
  return head.readUIntBE(NONCE, TIME) >= Date.now() && timingSafeEqual(raw.subarray(NONCE + TIME), seal(head, purpose, site.origin, user));
}

/** A challenge is good for one use. */
function spend(value: string): void {
  const now = Date.now();
  for (const [k, expires] of spent) if (expires < now) spent.delete(k);
  spent.set(value, now + TTL_MS);
}

const bytes = (v: unknown): Buffer => (typeof v === "string" && v.length < 8192 ? Buffer.from(v, "base64url") : Buffer.alloc(0));
const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest();

/** Checks what the browser says it signed: the challenge in it, to be spent once the rest is right, or null. */
function readClientData(raw: Buffer, type: string, purpose: Purpose, site: Site, user: string | null): string | null {
  let data: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    data = JSON.parse(raw.toString("utf8"));
  } catch {
    return null;
  }
  if (typeof data?.challenge !== "string" || !challengeOk(data.challenge, purpose, site, user)) return null;
  return data.origin === site.origin && data.type === type && data.crossOrigin !== true ? data.challenge : null;
}

const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;
const HAS_CREDENTIAL = 0x40;

function readAuthData(raw: Buffer, site: Site): { flags: number; counter: number } | null {
  if (raw.length < 37 || !raw.subarray(0, 32).equals(sha256(site.rpId))) return null;
  const flags = raw[32];
  if (!(flags & USER_PRESENT) || !(flags & USER_VERIFIED)) return null;
  return { flags, counter: raw.readUInt32BE(33) };
}

function readKey(der: Buffer) {
  try {
    const key = createPublicKey({ key: der, format: "der", type: "spki" });
    const ok = (key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1") || (key.asymmetricKeyType === "rsa" && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048);
    return ok ? key : null;
  } catch {
    return null;
  }
}

/** The answer to navigator.credentials.create(); null when anything is off. */
export function checkNew(body: Record<string, unknown>, site: Site, user: string): Pick<Passkey, "id" | "rpId" | "key" | "counter"> | null {
  const asked = readClientData(bytes(body.clientData), "webauthn.create", "add", site, user);
  if (!asked) return null;
  const raw = bytes(body.authData);
  const auth = readAuthData(raw, site);
  if (!auth || !(auth.flags & HAS_CREDENTIAL) || raw.length < 55) return null;
  // after the 37 bytes above: 16 of authenticator model, 2 of length, the credential id
  const id = raw.subarray(55, 55 + raw.readUInt16BE(53));
  if (id.length < 16 || id.length > 1023 || !id.equals(bytes(body.id))) return null;
  const der = bytes(body.publicKey);
  if (!readKey(der)) return null;
  spend(asked);
  return { id: id.toString("base64url"), rpId: site.rpId, key: der.toString("base64"), counter: auth.counter };
}

/** The answer to navigator.credentials.get() for a known passkey: its new counter, or null. Not null also proves that it is for `site.rpId`. */
export function checkUse(body: Record<string, unknown>, passkey: Passkey | undefined, site: Site, purpose: Purpose = "login", user: string | null = null): number | null {
  const clientData = bytes(body.clientData);
  const asked = readClientData(clientData, "webauthn.get", purpose, site, user);
  if (!asked || !passkey) return null;
  const raw = bytes(body.authData);
  const auth = readAuthData(raw, site);
  const key = readKey(Buffer.from(passkey.key, "base64"));
  if (!auth || !key) return null;
  if (!verify("sha256", Buffer.concat([raw, sha256(clientData)]), key, bytes(body.signature))) return null;
  // synced passkeys always say 0; one that counts must go up, or it is a copy
  if ((auth.counter || passkey.counter) && auth.counter <= passkey.counter) return null;
  spend(asked);
  return auth.counter;
}
