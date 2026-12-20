// Probes the public routes. Any answer below 500 counts as up: Cloudflare
// Access redirects and app logins (302/401/403) mean the route works.

import type { Route } from "../shared/types.ts";
import { settings } from "./settings.ts";

// A certificate we cannot verify on a Cloudflare-fronted hostname is what the
// court-ordered LaLiga blocking looks like from Spanish ISPs.
const BLOCK_CODES = /SELF_SIGNED|CERT_|UNABLE_TO_VERIFY|ALTNAME/;

/** True for the TLS errors that mean "someone else answered": the blockade, not an outage. */
export function isBlockade(code: string): boolean {
  return BLOCK_CODES.test(code);
}

async function probe(url: string): Promise<Pick<Route, "ok" | "blocked" | "status" | "ms" | "error">> {
  const started = performance.now();
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: { "User-Agent": "holonet-probe/0.1" },
    });
    await res.body?.cancel();
    return { ok: res.status < 500, blocked: false, status: res.status, ms: Math.round(performance.now() - started), error: null };
  } catch (err) {
    const code = (err as { cause?: { code?: string } }).cause?.code ?? (err as Error).name ?? "error";
    const blocked = isBlockade(code);
    return { ok: blocked ? null : false, blocked, status: null, ms: null, error: code };
  }
}

export async function collectRoutes(): Promise<Route[]> {
  const now = Date.now();
  return Promise.all(
    settings().routes.map(async (r) => ({ url: r.url, host: r.host, ...(await probe(r.url)), checkedAt: now })),
  );
}
