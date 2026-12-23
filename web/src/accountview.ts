// Your account, at the top of the settings: devices logged in and passkeys.

import type { Account } from "../../shared/types.ts";
import { addPasskey, currentUser, forget, getAccount, logout, passkeysWork } from "./auth.ts";
import { esc } from "./editor.ts";
import { ago, t } from "./i18n.ts";

export class AccountView {
  private data: Account | null = null;
  private adding = false;
  private status: { text: string; bad: boolean } | null = null;

  constructor(root: HTMLElement) {
    root.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>(".account [data-acc]");
      if (b) void this.act(b.dataset.acc!, b.dataset.id ?? "");
    });
    root.addEventListener("submit", (e) => {
      const form = (e.target as HTMLElement).closest<HTMLFormElement>(".account form");
      if (!form) return;
      e.preventDefault();
      void this.add(String(new FormData(form).get("code") ?? ""));
    });
  }

  /** The block for the settings window; `load` it once that is on screen. */
  html(): string {
    return `<section class="account">${this.inner()}</section>`;
  }

  async load(): Promise<void> {
    this.adding = false;
    this.status = null;
    this.data = (await getAccount()) ?? this.data;
    this.draw();
  }

  private draw(): void {
    const el = document.querySelector(".account");
    if (el) el.innerHTML = this.inner();
  }

  private async act(what: string, id: string): Promise<void> {
    if (what === "logout") return logout();
    this.status = null;
    if (what === "add") this.adding = true;
    else {
      if (what === "passkey" && !confirm(t("accRemoveSure"))) return;
      const next = await forget(what === "others" ? { others: true } : { [what]: id });
      if (next) this.data = next;
      else this.status = { text: t("loginOffline"), bad: true };
    }
    this.draw();
    if (this.adding) document.querySelector<HTMLInputElement>(".account input")?.focus();
  }

  private async add(code: string): Promise<void> {
    const result = await addPasskey(code).catch(() => null);
    if (result?.ok) {
      this.data = result.account;
      this.adding = false;
      this.status = { text: t("accAdded"), bad: false };
    } else this.status = { text: t(!result ? "loginOffline" : result.why === "code" ? "accBadCode" : "accNoDevice"), bad: true };
    this.draw();
  }

  private inner(): string {
    const d = this.data;
    const user = d?.user ?? currentUser() ?? "";
    const others = d ? d.sessions.filter((s) => !s.current).length : 0;
    const row = (title: string, sub: string, action: string) => `<li><div class="grow"><strong>${esc(title)}</strong><small>${esc(sub)}</small></div>${action}</li>`;
    return `<p class="session-line">${esc(t("sessionAs"))} <b>${esc(user)}</b>${d ? ` · ${esc(t(d.role === "owner" ? "roleOwner" : "roleAgent"))}` : ""} <button class="btn small" data-acc="logout">${esc(t("logoutBtn"))}</button></p>
      ${d ? `<h3>${esc(t("accPasskeys"))}</h3>
      ${d.passkeys.length ? `<ul>${d.passkeys.map((p) => row(p.name, p.lastUsed ? `${t("accUsed")} ${ago(p.lastUsed)}` : `${t("accCreated")} ${ago(p.createdAt)}`, `<button class="btn small" data-acc="passkey" data-id="${esc(p.id)}">${esc(t("accRemove"))}</button>`)).join("")}</ul>` : `<p class="hint">${esc(t("accNoPasskeys"))}</p>`}
      ${this.adding
        ? `<form class="form"><p class="hint">${esc(t("accCodeHint"))}</p><code>docker exec holonet node server/auth.ts invite ${esc(user)}</code>
            <label>${esc(t("accCode"))}<input name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" required maxlength="16"></label>
            <button class="btn primary" type="submit">${esc(t("accAdd"))}</button></form>`
        : passkeysWork() ? `<button class="btn small" data-acc="add">+ ${esc(t("accAdd"))}</button>` : ""}
      ${this.status ? `<p class="f-status${this.status.bad ? " bad" : ""}" role="status">${esc(this.status.text)}</p>` : ""}
      <h3>${esc(t("accDevices"))}</h3>
      <ul>${d.sessions.map((s) => row(s.device, s.current ? t("accThis") : `${t("accSeen")} ${ago(s.lastSeen)}`, s.current ? "" : `<button class="btn small" data-acc="session" data-id="${esc(s.id)}">${esc(t("accClose"))}</button>`)).join("")}</ul>
      ${others > 1 ? `<button class="btn small" data-acc="others">${esc(t("accCloseOthers"))}</button>` : ""}` : ""}`;
  }
}
