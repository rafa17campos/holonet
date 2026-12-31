// CVE details and "not applicable" marks, through vulnwatch's API.
//
// vulnwatch keeps the marks as a standard OpenVEX document and applies it
// itself: a finding marked not applicable leaves its counts, its metrics (so
// the Sith fighters here) and its alerts. holonet only shows the findings
// and forwards the marks; it stores nothing of its own.

import { readFileSync } from "node:fs";
import type { VexJustification, VexStatement, VulnDetails, VulnFinding } from "../shared/types.ts";
import { VEX_JUSTIFICATIONS } from "../shared/types.ts";
import { CONFIG } from "./config.ts";
import { settings } from "./settings.ts";

interface ReportFinding {
  id: string;
  pkg: string;
  installed: string;
  fixed: string;
  severity: string;
  kev?: unknown;
  title?: unknown;
  statement?: { "@id": string; status: string; justification?: string; impact_statement?: string; timestamp?: string; scope?: string; supplier?: string };
}

interface ReportDeployment {
  host: string;
  container: string;
  tag: string | null;
  scanned_at: string | null;
  findings?: ReportFinding[] | null;
  assessed?: ReportFinding[] | null;
  kev?: ReportFinding[] | null;
}

interface ReportHost {
  host: string;
  os: string | null;
  scanned_at: string | null;
  findings?: ReportFinding[] | null;
  assessed?: ReportFinding[] | null;
  kev?: ReportFinding[] | null;
}

/** How vulnwatch names a host's own OS packages next to its containers. */
export const HOST_CONTAINER = "(host)";

const REPORT_TTL_MS = 20_000;
let report: { at: number; deployments: ReportDeployment[] } | null = null;
let inflight: Promise<ReportDeployment[]> | null = null;

function token(file: string): string {
  if (!file) return "";
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

export class VulnError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function base(): string {
  const url = settings().vulnwatchUrl;
  if (!url) throw new VulnError(503, "vulnwatch is not configured (settings: vulnwatchUrl)");
  return url;
}

async function call(path: string, init: RequestInit & { vex?: boolean } = {}): Promise<Response> {
  const secret = token(init.vex ? CONFIG.vulnwatchVexTokenFile : CONFIG.vulnwatchTokenFile);
  if (!secret) throw new VulnError(503, init.vex ? "no vulnwatch VEX token configured" : "no vulnwatch token configured");
  const res = await fetch(`${base()}${path}`, {
    ...init,
    redirect: "error",
    headers: { ...(init.headers ?? {}), Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(15_000),
  });
  return res;
}

async function deployments(fresh = false): Promise<ReportDeployment[]> {
  if (!fresh && report && Date.now() - report.at < REPORT_TTL_MS) return report.deployments;
  inflight ??= (async () => {
    try {
      const res = await call("/v1/report");
      if (!res.ok) throw new VulnError(502, `vulnwatch answered ${res.status}`);
      const body = (await res.json()) as { deployments?: ReportDeployment[]; hosts?: ReportHost[] };
      const hosts = (body.hosts ?? []).map((h): ReportDeployment => ({
        host: h.host, container: HOST_CONTAINER, tag: h.os, scanned_at: h.scanned_at, findings: h.findings, assessed: h.assessed, kev: h.kev,
      }));
      report = { at: Date.now(), deployments: [...(body.deployments ?? []), ...hosts] };
      return report.deployments;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

const finding = (f: ReportFinding): VulnFinding => ({
  id: String(f.id),
  pkg: String(f.pkg),
  installed: String(f.installed ?? ""),
  fixed: String(f.fixed ?? ""),
  severity: String(f.severity ?? ""),
  ...(f.kev ? { kev: true } : {}),
  ...(typeof f.title === "string" && f.title ? { title: f.title.slice(0, 300) } : {}),
});

const isMain = (f: ReportFinding) => f.severity === "CRITICAL" || f.severity === "HIGH";

const statement = (s: NonNullable<ReportFinding["statement"]>): VexStatement => ({
  id: String(s["@id"] ?? ""),
  status: String(s.status ?? ""),
  justification: (VEX_JUSTIFICATIONS as readonly string[]).includes(s.justification ?? "") ? (s.justification as VexJustification) : null,
  impactStatement: s.impact_statement ?? null,
  timestamp: s.timestamp ?? null,
  scope: s.scope === "package" ? "package" : "image",
  author: s.supplier ? s.supplier.replace(/ \(holonet\)$/, "") : null,
});

export async function vulnDetails(host: string, container: string, fresh = false): Promise<VulnDetails> {
  const d = (await deployments(fresh)).find((x) => x.host === host && x.container === container);
  if (!d) throw new VulnError(404, "vulnwatch does not watch that container");
  return {
    host,
    container,
    tag: d.tag,
    scannedAt: d.scanned_at,
    // CRITICAL/HIGH, plus exploited-in-the-wild ones of any severity (KEV)
    findings: [...(d.findings ?? []), ...(d.kev ?? []).filter((f) => !isMain(f)).map((f) => ({ ...f, kev: true }))].map(finding),
    assessed: (d.assessed ?? [])
      .filter((f) => (isMain(f) || f.kev) && f.statement)
      .map((f) => ({ ...finding(f), statement: statement(f.statement!) })),
    canMark: Boolean(token(CONFIG.vulnwatchVexTokenFile)),
  };
}

const ID_RE = /^[A-Za-z][A-Za-z0-9]*-[A-Za-z0-9][A-Za-z0-9._:-]{1,80}$/;

/** Validates what the page sends; vulnwatch checks again. */
export function markRequest(body: unknown): Record<string, string> | string {
  const o = (body ?? {}) as Record<string, unknown>;
  const s = (k: string, max: number) => (typeof o[k] === "string" && (o[k] as string).length <= max ? (o[k] as string).trim() : "");
  const req = {
    vulnerability: s("vulnerability", 100),
    host: s("host", 64),
    container: s("container", 128),
    package: s("package", 256),
    scope: s("scope", 10) || "image",
    justification: s("justification", 60),
    impact_statement: s("impactStatement", 1000),
  };
  if (!ID_RE.test(req.vulnerability)) return "vulnerability: an ID such as CVE-2026-12345";
  if (!req.host || !req.container || !req.package) return "host, container and package are required";
  if (req.scope !== "image" && req.scope !== "package") return "scope: image or package";
  if (!(VEX_JUSTIFICATIONS as readonly string[]).includes(req.justification)) return "justification: one of the OpenVEX justifications";
  return req;
}

/** Waits (briefly) until vulnwatch's report reflects a change, then returns the new details. */
async function settled(host: string, container: string, done: (d: VulnDetails) => boolean): Promise<VulnDetails> {
  let last = await vulnDetails(host, container, true);
  for (let i = 0; i < 12 && !done(last); i++) {
    await new Promise((r) => setTimeout(r, 1000));
    last = await vulnDetails(host, container, true);
  }
  return last;
}

export async function mark(req: Record<string, string>, user: string): Promise<VulnDetails> {
  const res = await call("/v1/vex/statements", {
    vex: true,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...req, impact_statement: req.impact_statement || undefined, author: `${user} (holonet)` }),
  });
  if (!res.ok) {
    const err = ((await res.json().catch(() => ({}))) as { error?: string; detail?: string }) ?? {};
    throw new VulnError(res.status === 409 || res.status === 404 || res.status === 400 ? res.status : 502, err.detail ?? err.error ?? `vulnwatch answered ${res.status}`);
  }
  return settled(req.host, req.container, (d) => d.assessed.some((f) => f.id === req.vulnerability && f.pkg === req.package));
}

export async function unmark(id: string, host: string, container: string): Promise<VulnDetails> {
  if (!/^[A-Za-z0-9:#._-]{1,200}$/.test(id)) throw new VulnError(400, "bad statement id");
  const short = id.includes("#") ? id.split("#").pop()! : id;
  const res = await call(`/v1/vex/statements/${encodeURIComponent(short)}`, { vex: true, method: "DELETE" });
  if (!res.ok && res.status !== 404) throw new VulnError(502, `vulnwatch answered ${res.status}`);
  return settled(host, container, (d) => !d.assessed.some((f) => f.statement.id === id));
}
