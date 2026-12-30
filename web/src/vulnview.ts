// The CVEs of one container, in its card: what fixes each one, and a
// "not applicable" mark that vulnwatch stores as a standard OpenVEX statement.

import { fixAction } from "../../shared/fix.ts";
import type { Container, VexJustification, VulnDetails, VulnFinding } from "../../shared/types.ts";
import { VEX_JUSTIFICATIONS } from "../../shared/types.ts";
import { writeFetch } from "./auth.ts";
import { ago, t, tJustification, tJustificationHelp } from "./i18n.ts";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const FRESH_MS = 60_000;
const keyOf = (c: Pick<Container, "host" | "name">) => `${c.host}/${c.name}`;
const findingKey = (f: VulnFinding) => `${f.id}|${f.pkg}`;
const link = (id: string) => `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;

interface Entry {
  at: number;
  data?: VulnDetails;
  error?: string;
  loading?: boolean;
}

async function send(method: "POST" | "DELETE", body: unknown): Promise<VulnDetails> {
  const res = await writeFetch("api/vex", {
    method,
    headers: { "Content-Type": "application/json", "X-Holonet-Write": "1" },
    body: JSON.stringify(body),
  });
  const out = (await res.json().catch(() => ({}))) as VulnDetails & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `HTTP ${res.status}`);
  return out;
}

/** CISA lists the CVE as exploited in the wild. */
const kevBadge = (f: VulnFinding) => (f.kev ? `<b class="kev" title="${esc(t("vulnKevTitle"))}">KEV</b>` : "");

/** What the flaw is, as the advisory puts it: always in English. */
const titleHtml = (f: VulnFinding) => (f.title ? `<span class="what" lang="en">${esc(f.title)}</span>` : "");

export class VulnView {
  private cache = new Map<string, Entry>();
  /** The finding whose "not applicable" form is open. */
  private form: { container: string; finding: string } | null = null;
  private status: { text: string; bad: boolean } | null = null;
  /** What was typed in the form, kept when a save fails. */
  private typed: { justification: string; scope: string; note: string } | null = null;
  private highOpen = new Set<string>();

  private readonly redraw: () => void;

  constructor(redraw: () => void) {
    this.redraw = redraw;
  }

  /** True while a form is open: the card must not be redrawn under the fingers. */
  get editing(): boolean {
    return this.form !== null;
  }

  private load(c: Container, force = false): Entry {
    const key = keyOf(c);
    const entry = this.cache.get(key);
    if (entry && (entry.loading || (!force && Date.now() - entry.at < FRESH_MS))) return entry;
    const next: Entry = { ...entry, at: Date.now(), loading: true };
    this.cache.set(key, next);
    const q = new URLSearchParams({ host: c.host, container: c.name });
    fetch(`api/vulns?${q}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as VulnDetails & { error?: string };
        if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
        this.cache.set(key, { at: Date.now(), data: body });
      })
      .catch((err: Error) => this.cache.set(key, { at: Date.now(), data: entry?.data, error: err.message }))
      .finally(() => this.redraw());
    return next;
  }

  html(c: Container, configured: boolean): string {
    // vulns is null when vulnwatch has no result for the image: nothing to show
    if (!c.vulns) return "";
    const head = `<h3>${esc(t("vulnFindings"))}</h3>`;
    if (!configured) return `${head}<p class="hint">${esc(t("vulnOff"))}</p>`;
    const entry = this.load(c);
    const d = entry.data;
    if (!d) return `${head}<p class="hint">${esc(entry.error ? `${t("vulnUnavailable")}: ${entry.error}` : t("vulnLoading"))}</p>`;
    const crit = d.findings.filter((f) => f.severity === "CRITICAL");
    const high = d.findings.filter((f) => f.severity === "HIGH");
    const kevLow = d.findings.filter((f) => f.kev && f.severity !== "CRITICAL" && f.severity !== "HIGH");
    const key = keyOf(c);
    const fixable = d.findings.some((f) => f.fixed);
    // with a patched critical, the card already says at the top what to do
    const hint = !fixable || fixAction(c) || c.updateSnoozed ? "" : c.update ? t("vulnUpdateHint").replace("{tag}", c.update.tag === "digest" ? t("digest") : c.update.tag) : t(c.built ? "vulnRebuildHint" : "vulnNoUpdateHint");
    const rows = (list: VulnFinding[]) => list.map((f) => this.row(key, f, d.canMark)).join("");
    return `${head}
      <p class="dim small">${esc(t("vulnScanned"))} ${d.scannedAt ? esc(ago(Date.parse(d.scannedAt))) : "?"}${entry.error ? ` · <span class="bad-text">${esc(t("vulnUnavailable"))}</span>` : ""}</p>
      ${hint ? `<p class="hint">${esc(hint)}</p>` : ""}
      ${this.status ? `<p class="f-status ${this.status.bad ? "bad" : ""}">${esc(this.status.text)}</p>` : ""}
      ${!crit.length && !high.length && !kevLow.length ? `<p class="hint">${esc(t("vulnNone"))}</p>` : ""}
      ${kevLow.length ? `<h4 class="vh c">${esc(t("vulnKevLow"))} · ${kevLow.length}</h4><ul class="list vulns">${rows(kevLow)}</ul>` : ""}
      ${crit.length ? `<h4 class="vh c">${esc(t("vulnCritical"))} · ${crit.length}</h4><ul class="list vulns">${rows(crit)}</ul>` : ""}
      ${high.length ? `<details class="vh-more" data-vex-high="${esc(key)}" ${this.highOpen.has(key) || high.some((f) => this.isOpen(key, f)) ? "open" : ""}><summary><h4 class="vh h">${esc(t("vulnHigh"))} · ${high.length}</h4></summary><ul class="list vulns">${rows(high)}</ul></details>` : ""}
      ${d.assessed.length ? `<h4 class="vh na">${esc(t("vulnAssessed"))} · ${d.assessed.length}</h4><ul class="list vulns">${d.assessed.map((f) => this.assessedRow(f, d.canMark)).join("")}</ul>` : ""}
      <p class="dim small">${esc(d.canMark ? t("vulnStandard") : t("vulnReadOnly"))}</p>`;
  }

  private isOpen(container: string, f: VulnFinding): boolean {
    return this.form?.container === container && this.form.finding === findingKey(f);
  }

  private row(container: string, f: VulnFinding, canMark: boolean): string {
    const fix = f.fixed ? `${esc(f.installed)} → <b>${esc(f.fixed)}</b>` : `${esc(f.installed)} · <span class="dim">${esc(t("vulnNoFix"))}</span>`;
    const open = this.isOpen(container, f);
    return `<li class="vuln"><div class="vrow"><span><a href="${link(f.id)}" target="_blank" rel="noreferrer">${esc(f.id)}</a>
        <code>${esc(f.pkg)}</code>${kevBadge(f)}${titleHtml(f)}<small>${fix}</small></span>
        ${canMark && !open ? `<button class="btn small" data-vex-open="${esc(findingKey(f))}">${esc(t("vulnMark"))}</button>` : ""}</div>
      ${open ? this.formHtml() : ""}</li>`;
  }

  private formHtml(): string {
    const v = this.typed;
    const chosen = (VEX_JUSTIFICATIONS as readonly string[]).includes(v?.justification ?? "") ? (v!.justification as VexJustification) : VEX_JUSTIFICATIONS[0];
    const sel = (on: boolean) => (on ? " selected" : "");
    return `<div class="vexform" data-vexform>
      <label>${esc(t("vulnWhy"))}<select name="justification">${VEX_JUSTIFICATIONS.map((j) => `<option value="${j}"${sel(j === chosen)}>${esc(tJustification(j))}</option>`).join("")}</select></label>
      <p class="hint" data-vex-help>${esc(tJustificationHelp(chosen))}</p>
      <label>${esc(t("vulnScope"))}<select name="scope"><option value="image">${esc(t("vulnScopeImage"))}</option><option value="package"${sel(v?.scope === "package")}>${esc(t("vulnScopePackage"))}</option></select></label>
      <label>${esc(t("vulnNote"))}<textarea name="note" maxlength="1000" rows="2" placeholder="${esc(t("vulnNotePlaceholder"))}">${esc(v?.note ?? "")}</textarea></label>
      <div class="f-actions"><button class="btn primary" data-vex-save>${esc(t("vulnSave"))}</button><button class="btn" data-vex-cancel>${esc(t("vulnCancel"))}</button></div>
    </div>`;
  }

  private assessedRow(f: VulnDetails["assessed"][number], canMark: boolean): string {
    const s = f.statement;
    const why = s.justification ? tJustification(s.justification) : s.status;
    const scope = s.scope === "package" ? t("vulnScopePackage") : t("vulnScopeImage");
    return `<li class="vuln na"><div class="vrow"><span><a href="${link(f.id)}" target="_blank" rel="noreferrer">${esc(f.id)}</a>
        <code>${esc(f.pkg)}</code><b class="sev ${f.severity === "CRITICAL" ? "c" : "h"}">${esc((f.severity || "?").charAt(0))}</b>${kevBadge(f)}${titleHtml(f)}
        <small>${esc(why)} · ${esc(scope)}${s.author ? ` · ${esc(s.author)}` : ""}${s.timestamp ? ` · ${esc(ago(Date.parse(s.timestamp)))}` : ""}${s.impactStatement ? ` — ${esc(s.impactStatement)}` : ""}</small></span>
        ${canMark ? `<button class="btn small" data-vex-undo="${esc(s.id)}">${esc(t("vulnUndo"))}</button>` : ""}</div></li>`;
  }

  /** Handles clicks and changes inside the card; true when it was ours. */
  handle(e: Event, c: Container | null): boolean {
    const target = e.target as HTMLElement;
    if (!c) return false;
    const key = keyOf(c);
    if (e.type === "toggle" && target.matches("details[data-vex-high]")) {
      if ((target as HTMLDetailsElement).open) this.highOpen.add(key);
      else this.highOpen.delete(key);
      return true;
    }
    if (e.type === "change" && target.matches("[data-vexform] select[name=justification]")) {
      const help = target.closest("[data-vexform]")?.querySelector("[data-vex-help]");
      if (help) help.textContent = tJustificationHelp((target as HTMLSelectElement).value as VexJustification);
      return true;
    }
    if (e.type !== "click") return false;
    const open = target.closest<HTMLElement>("[data-vex-open]");
    if (open) {
      this.form = { container: key, finding: open.dataset.vexOpen! };
      this.status = null;
      this.typed = null;
      this.redraw();
      target.ownerDocument.querySelector<HTMLElement>("[data-vexform] select")?.focus();
      return true;
    }
    if (target.closest("[data-vex-cancel]")) {
      this.form = null;
      this.redraw();
      return true;
    }
    const save = target.closest("[data-vex-save]");
    if (save && this.form) {
      const box = save.closest<HTMLElement>("[data-vexform]")!;
      const [id, ...pkg] = this.form.finding.split("|");
      const value = (name: string) => box.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name=${name}]`)?.value ?? "";
      this.typed = { justification: value("justification"), scope: value("scope"), note: value("note") };
      const body = { vulnerability: id, package: pkg.join("|"), host: c.host, container: c.name, justification: this.typed.justification, scope: this.typed.scope, impactStatement: this.typed.note.trim() };
      this.write("POST", body, key);
      return true;
    }
    const undo = target.closest<HTMLElement>("[data-vex-undo]");
    if (undo) {
      this.write("DELETE", { id: undo.dataset.vexUndo, host: c.host, container: c.name }, key);
      return true;
    }
    return false;
  }

  private write(method: "POST" | "DELETE", body: unknown, key: string): void {
    this.status = { text: t("vulnSaving"), bad: false };
    const formBefore = this.form;
    this.form = null;
    this.redraw();
    send(method, body)
      .then((data) => {
        this.cache.set(key, { at: Date.now(), data });
        this.status = null;
        this.typed = null;
      })
      .catch((err: Error) => {
        this.form = formBefore;
        this.status = { text: `${t("saveError")}: ${err.message}`, bad: true };
      })
      .finally(() => this.redraw());
  }

  /** Another card was opened: forget the open form and the last message. */
  reset(): void {
    this.form = null;
    this.status = null;
    this.typed = null;
  }
}
