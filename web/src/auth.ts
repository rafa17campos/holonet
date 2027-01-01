// Logging in: nothing is shown without a session. With a passkey (fingerprint,
// face, device PIN) where the browser has them, or user and password.

import type { Account, Job, JobTask, MergeRef, MergeAnswer, MergeState, Merged, PasskeyHere, Role, Settings } from "../../shared/types.ts";
import { getLang, t } from "./i18n.ts";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

let current: string | null = null;
let role: Role | null = null;
export const currentUser = () => current;
/** Agents look and mark CVEs; the settings are for owners. The server decides, this only hides buttons. */
export const canEdit = () => role === "owner";
let launcher = false;
/** Is there a launcher on the server, and may we use it? */
export const canLaunch = () => launcher;

const writeHeaders = { "Content-Type": "application/json", "X-Holonet-Write": "1" };
const post = (url: string, body: unknown = {}) => fetch(url, { method: "POST", headers: writeHeaders, body: JSON.stringify(body) });

interface Me {
  user: string | null;
  role: Role | null;
  accounts: boolean;
  launcher?: boolean;
}

/** Who the server says we are; null when it does not answer. */
async function whoAmI(): Promise<Me | null> {
  try {
    const res = await fetch("api/me", { redirect: "manual" });
    // holonet never redirects: a login in front of it does, once its own session is over
    if (res.type === "opaqueredirect") return { user: null, role: null, accounts: true };
    return res.ok ? ((await res.json()) as Me) : null;
  } catch {
    return null;
  }
}

/** The session is gone: load again, so nothing that was on screen stays behind the login. */
const startOver = () => location.reload();

/** After the stream is refused: was it the session, or is the server just away? */
export async function checkSession(): Promise<void> {
  const me = await whoAmI();
  if (me && !me.user) startOver();
}

export async function logout(): Promise<void> {
  await post("api/logout").catch(() => undefined);
  startOver();
}

/** fetch for changes; a refused session goes back to the login. */
export async function writeFetch(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status === 401) startOver();
  return res;
}

// --- passkeys ------------------------------------------------------------------------

export const passkeysWork = () => window.isSecureContext && "PublicKeyCredential" in window;

const encode = (data: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(data))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const decode = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

interface LoginOptions {
  challenge: string;
  rpId: string;
}
let ready: { at: number; options: LoginOptions } | null = null;

/** Asked for ahead of the tap: Safari wants the prompt straight after it. */
async function prepare(): Promise<LoginOptions> {
  if (ready && Date.now() - ready.at < 4 * 60_000) return ready.options;
  const res = await post("api/passkey/login/options");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  ready = { at: Date.now(), options: (await res.json()) as LoginOptions };
  return ready.options;
}

/** Asks the device to sign with a passkey; throws a DOMException when it is closed. */
async function usePasskey(o: LoginOptions & { allow?: string[] }) {
  const cred = (await navigator.credentials.get({
    publicKey: { challenge: decode(o.challenge), rpId: o.rpId, userVerification: "required", allowCredentials: (o.allow ?? []).map((id) => ({ type: "public-key" as const, id: decode(id) })) },
  })) as PublicKeyCredential | null;
  if (!cred) return null;
  const r = cred.response as AuthenticatorAssertionResponse;
  return { id: encode(cred.rawId), clientData: encode(r.clientDataJSON), authData: encode(r.authenticatorData), signature: encode(r.signature) };
}

/** Why something was not confirmed: not with a passkey, or there is none for this address to do it with. */
export type NotConfirmed = "unconfirmed" | "noPasskey";

/** Has an action signed with a passkey. */
export async function prove(
  action: { for: "invite" } | { for: "remove"; passkey: string } | { for: "launch"; task: JobTask } | { for: "merge"; pull: MergeRef } | { for: "sources"; sources: Pick<Settings, "grafanaUrl" | "vulnwatchUrl" | "homeAssistantUrl"> },
): Promise<{ proof: unknown } | NotConfirmed> {
  try {
    const asked = await post("api/passkey/confirm/options", action);
    if (asked.status === 401) startOver();
    if (!asked.ok) return ((await asked.json()) as { noPasskey?: boolean }).noPasskey ? "noPasskey" : "unconfirmed";
    const proof = await usePasskey((await asked.json()) as LoginOptions & { allow: string[] });
    return proof ? { proof } : "unconfirmed";
  } catch {
    // closed or timed out
    return "unconfirmed";
  }
}

/** Does one thing the server only accepts confirmed with a passkey. */
async function confirmed<T extends object>(action: { for: "invite" } | { for: "remove"; passkey: string }, url: string): Promise<T | NotConfirmed> {
  const proven = await prove(action);
  if (typeof proven === "string") return proven;
  try {
    const res = await post(url, { ...action, ...proven });
    return res.ok ? ((await res.json()) as T) : "unconfirmed";
  } catch {
    return "unconfirmed";
  }
}

/** A code to add a passkey on another device. */
export const inviteDevice = () => confirmed<{ code: string; expires: number }>({ for: "invite" }, "api/passkey/invite");
export const removePasskey = (passkey: string) => confirmed<Account>({ for: "remove", passkey }, "api/passkey/remove");

/** Opens a Claude session for this; `why` is a NotConfirmed or what the server said. */
export async function launchJob(task: JobTask): Promise<{ ok: true; job: Job } | { ok: false; why: string }> {
  const proven = await prove({ for: "launch", task });
  if (typeof proven === "string") return { ok: false, why: proven };
  try {
    const res = await post("api/jobs", { task, lang: getLang(), ...proven });
    const body = (await res.json()) as { job?: Job; error?: string };
    return body.job ? { ok: true, job: body.job } : { ok: false, why: res.status === 403 ? "unconfirmed" : (body.error ?? `HTTP ${res.status}`) };
  } catch {
    return { ok: false, why: t("loginOffline") };
  }
}

/** Merges a pull request at that commit; `why` is a NotConfirmed or what the server said. */
export async function mergePull(pull: MergeRef): Promise<{ ok: true; done: MergeAnswer } | { ok: false; why: string }> {
  const proven = await prove({ for: "merge", pull });
  if (typeof proven === "string") return { ok: false, why: proven };
  try {
    const res = await post("api/merge", { pull, ...proven });
    const body = (await res.json()) as Partial<Merged> & { checking?: number; error?: string };
    return res.ok && (body.merged || body.checking) ? { ok: true, done: body as MergeAnswer } : { ok: false, why: res.status === 403 ? "unconfirmed" : (body.error ?? `HTTP ${res.status}`) };
  } catch {
    return { ok: false, why: t("loginOffline") };
  }
}

/** How a merge nobody said the end of is going; null when the server does not answer now. */
export async function mergeState(id: number): Promise<MergeState | null> {
  const res = await fetch(`api/merge?id=${id}`).catch(() => null);
  if (res?.status === 401) startOver();
  // not for us any more, or not there: nobody is going to say
  if (res?.status === 403 || res?.status === 404) return { state: "unknown", branch: null, error: null };
  return res?.ok ? res.json().catch(() => null) : null;
}

export async function getJobs(): Promise<{ ready: boolean; passkey: PasskeyHere; jobs: Job[] } | null> {
  const res = await fetch("api/jobs").catch(() => null);
  if (res?.status === 401) startOver();
  return res?.ok ? res.json() : null;
}

export async function closeJob(id: number): Promise<Job[] | null> {
  const res = await post("api/jobs/close", { id }).catch(() => null);
  return res?.ok ? ((await res.json()) as { jobs: Job[] }).jobs : null;
}

async function passkeyLogin(): Promise<string | null> {
  const options = await prepare();
  const proof = await usePasskey(options);
  // a challenge is good for one try
  ready = null;
  if (!proof) return null;
  const res = await post("api/passkey/login", proof);
  return res.ok ? ((await res.json()) as { user: string }).user : null;
}

/** Makes a passkey on this device; the code comes from another device or the server's machine. */
export async function addPasskey(code: string): Promise<{ ok: true; account: Account } | { ok: false; why: "code" | "device" }> {
  const res = await post("api/passkey/add/options", { code });
  if (res.status === 401) startOver();
  if (!res.ok) return { ok: false, why: "code" };
  const o = (await res.json()) as { challenge: string; rpId: string; userId: string; user: string; exclude: string[] };
  try {
    const cred = (await navigator.credentials.create({
      publicKey: {
        challenge: decode(o.challenge),
        rp: { id: o.rpId, name: "Holonet" },
        user: { id: decode(o.userId), name: o.user, displayName: o.user },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        excludeCredentials: o.exclude.map((id) => ({ type: "public-key" as const, id: decode(id) })),
        attestation: "none",
      },
    })) as PublicKeyCredential | null;
    const r = cred?.response as AuthenticatorAttestationResponse | undefined;
    const key = r?.getPublicKey();
    if (!cred || !r || !key) return { ok: false, why: "device" };
    const done = await post("api/passkey/add", { code, id: encode(cred.rawId), clientData: encode(r.clientDataJSON), authData: encode(r.getAuthenticatorData()), publicKey: encode(key) });
    return done.ok ? { ok: true, account: (await done.json()) as Account } : { ok: false, why: "device" };
  } catch {
    // closed, timed out, or this device already has one
    return { ok: false, why: "device" };
  }
}

export async function getAccount(): Promise<Account | null> {
  const res = await fetch("api/account").catch(() => null);
  if (res?.status === 401) startOver();
  return res?.ok ? ((await res.json()) as Account) : null;
}

export async function forget(what: { session?: string; others?: boolean }): Promise<Account | null> {
  const res = await post("api/account/forget", what).catch(() => null);
  if (res?.status === 401) startOver();
  return res?.ok ? ((await res.json()) as Account) : null;
}

// --- the way in ------------------------------------------------------------------------

/** Resolves once there is a session, showing the login until then. */
export async function signedIn(): Promise<void> {
  let me = await whoAmI();
  if (!me?.user) {
    const gate = document.createElement("main");
    gate.className = "gate";
    document.body.append(gate);
    while (!me) {
      gate.innerHTML = `<div class="gate-card"><p>${esc(t("loginOffline"))}</p></div>`;
      await new Promise((r) => setTimeout(r, 3000));
      me = await whoAmI();
    }
    current = me.user ?? (await askAt(gate, me.accounts));
    // the role comes with a second look: a login only answers with the name
    me = (await whoAmI()) ?? me;
    gate.remove();
  } else current = me.user;
  role = me.role;
  launcher = me.launcher === true;
}

function askAt(gate: HTMLElement, accounts: boolean): Promise<string> {
  const head = `<img src="icon-192.png" alt="" width="96" height="96"><h1>${esc(t("title"))}</h1>`;
  const problem = !window.isSecureContext ? t("loginInsecure") : !accounts ? t("loginNoAccounts") : null;
  if (problem) {
    gate.innerHTML = `<div class="gate-card">${head}<p>${esc(problem)}</p>${accounts ? "" : "<code>docker exec -it holonet node server/auth.ts set-password &lt;user&gt;</code>"}</div>`;
    return new Promise(() => {});
  }
  gate.innerHTML = `<div class="gate-card">${head}
    ${passkeysWork() ? `<button class="btn primary gate-key">${esc(t("loginPasskey"))}</button><p class="gate-or">${esc(t("loginOr"))}</p>` : ""}
    <form class="form" autocomplete="on">
      <label>${esc(t("loginUser"))}<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="32"></label>
      <label>${esc(t("loginPassword"))}<input name="password" type="password" autocomplete="current-password" required maxlength="256"></label>
      <button class="btn" type="submit">${esc(t("loginGo"))}</button>
    </form>
    <p class="f-status" role="status"></p></div>`;
  const form = gate.querySelector("form")!;
  const status = gate.querySelector<HTMLElement>(".f-status")!;
  const say = (text: string, bad = false) => {
    status.className = bad ? "f-status bad" : "f-status";
    status.textContent = text;
  };
  if (passkeysWork()) void prepare().catch(() => undefined);
  return new Promise((resolve) => {
    gate.querySelector(".gate-key")?.addEventListener("click", async () => {
      say(t("loginChecking"));
      try {
        const user = await passkeyLogin();
        if (user) return resolve(user);
        say(t("loginPasskeyWrong"), true);
      } catch (err) {
        // NotAllowedError: closed by hand, or there is no passkey here
        ready = null;
        say(err instanceof DOMException ? t("loginPasskeyNone") : t("loginOffline"), true);
      }
      void prepare().catch(() => undefined);
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = new FormData(form);
      say(t("loginChecking"));
      try {
        const res = await post("api/login", { user: data.get("username"), password: data.get("password") });
        const body = (await res.json().catch(() => ({}))) as { user?: string; retryAfter?: number };
        if (res.ok && body.user) return resolve(body.user);
        say(res.status === 429 ? t("loginWait").replace("{s}", String(body.retryAfter ?? "?")) : t("loginWrong"), true);
        form.querySelector<HTMLInputElement>("input[name=password]")!.select();
      } catch {
        say(t("loginOffline"), true);
      }
    });
  });
}
