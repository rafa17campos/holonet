// Logging in: only asked for when a change needs it (a settings save, a
// "not applicable" mark), then the change is sent again.

import { t } from "./i18n.ts";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

let current: string | null = null;
const listeners = new Set<(user: string | null) => void>();

export const currentUser = () => current;
export function onUserChange(fn: (user: string | null) => void): void {
  listeners.add(fn);
}
function setUser(user: string | null): void {
  current = user;
  for (const fn of listeners) fn(user);
}

export async function refreshUser(): Promise<void> {
  try {
    const res = await fetch("api/me");
    const body = (await res.json()) as { user: string | null };
    setUser(body.user ?? null);
  } catch {
    // offline: keep what we knew
  }
}

const writeHeaders = { "Content-Type": "application/json", "X-Holonet-Write": "1" };

export async function logout(): Promise<void> {
  await fetch("api/logout", { method: "POST", headers: writeHeaders, body: "{}" }).catch(() => undefined);
  setUser(null);
}

/** Shows the login window; resolves true once logged in, false if closed. */
export function askLogin(): Promise<boolean> {
  document.querySelector(".login-dlg")?.remove();
  const dlg = document.createElement("div");
  dlg.className = "legend login-dlg";
  dlg.setAttribute("role", "dialog");
  dlg.setAttribute("aria-modal", "true");
  dlg.innerHTML = `<div class="legend-card login-card">
    <button class="close" aria-label="${esc(t("close"))}">✕</button>
    <h2>${esc(t("loginTitle"))}</h2>
    <p class="hint">${esc(t("loginHint"))}</p>
    <form class="form" autocomplete="on">
      <label>${esc(t("loginUser"))}<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="32"></label>
      <label>${esc(t("loginPassword"))}<input name="password" type="password" autocomplete="current-password" required maxlength="256"></label>
      <p class="f-status" aria-live="polite"></p>
      <div class="f-actions"><button class="btn primary" type="submit">${esc(t("loginGo"))}</button></div>
    </form>
  </div>`;
  document.body.append(dlg);
  const form = dlg.querySelector("form")!;
  const status = dlg.querySelector<HTMLElement>(".f-status")!;
  const lastFocus = document.activeElement as HTMLElement | null;
  form.querySelector<HTMLInputElement>("input")!.focus();
  return new Promise((resolve) => {
    const close = (ok: boolean) => {
      dlg.remove();
      lastFocus?.focus();
      resolve(ok);
    };
    dlg.querySelector(".close")!.addEventListener("click", () => close(false));
    dlg.addEventListener("click", (e) => {
      if (e.target === dlg) close(false);
    });
    dlg.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close(false);
      }
    });
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = new FormData(form);
      status.className = "f-status";
      status.textContent = t("loginChecking");
      try {
        const res = await fetch("api/login", {
          method: "POST",
          headers: writeHeaders,
          body: JSON.stringify({ user: data.get("username"), password: data.get("password") }),
        });
        const body = (await res.json().catch(() => ({}))) as { user?: string; retryAfter?: number };
        if (res.ok && body.user) {
          setUser(body.user);
          return close(true);
        }
        status.className = "f-status bad";
        status.textContent = res.status === 429 ? t("loginWait").replace("{s}", String(body.retryAfter ?? "?")) : t("loginWrong");
        form.querySelector<HTMLInputElement>("input[name=password]")!.select();
      } catch {
        status.className = "f-status bad";
        status.textContent = t("loginOffline");
      }
    });
  });
}

/**
 * fetch for changes: when the server asks for a login, shows the window and
 * sends the request again once logged in.
 */
export async function writeFetch(url: string, init: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status !== 401) return res;
  const body = (await res.clone().json().catch(() => ({}))) as { login?: boolean; noAccounts?: boolean };
  if (!body.login || body.noAccounts) return res;
  setUser(null);
  return (await askLogin()) ? fetch(url, init) : res;
}
