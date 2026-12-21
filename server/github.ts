// The state of the pull requests that sessions opened: open, merged, checks.
// Optional: without a token file nothing is asked and the cards show the bare link.

import { readFileSync } from "node:fs";
import type { PullRequest, Session } from "../shared/types.ts";
import { CONFIG } from "./config.ts";

type PrState = Pick<PullRequest, "state" | "checks">;
const known = new Map<string, PrState>();
const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

interface PrNode {
  state?: string;
  isDraft?: boolean;
  commits?: { nodes?: { commit?: { statusCheckRollup?: { state?: string } | null } }[] };
}

/** A GraphQL pull request node in our words. */
export function readPr(node: PrNode): PrState {
  const rollup = node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state;
  return {
    state: node.state === "MERGED" ? "merged" : node.state === "CLOSED" ? "closed" : node.isDraft ? "draft" : "open",
    checks: rollup === "SUCCESS" ? "ok" : rollup === "FAILURE" || rollup === "ERROR" ? "fail" : rollup ? "pending" : null,
  };
}

/** One query for all of them, each under its own alias. */
export function prQuery(prs: PullRequest[]): { query: string; list: PullRequest[] } {
  const list = prs.filter((p) => {
    const [owner, name, ...rest] = p.repo.split("/");
    return !rest.length && NAME_RE.test(owner ?? "") && NAME_RE.test(name ?? "") && Number.isInteger(p.number);
  });
  const parts = list.map((p, i) => {
    const [owner, name] = p.repo.split("/");
    return `p${i}: repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${p.number}) { state isDraft commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }`;
  });
  return { query: `{ ${parts.join(" ")} }`, list };
}

export async function refreshPrs(sessions: Session[]): Promise<void> {
  if (!CONFIG.githubTokenFile) return;
  const token = readFileSync(CONFIG.githubTokenFile, "utf8").trim();
  if (!token) return;
  const wanted = new Map<string, PullRequest>();
  for (const s of sessions) if (s.pr) wanted.set(s.pr.url, s.pr);
  for (const url of known.keys()) if (!wanted.has(url)) known.delete(url);
  // a merged one does not change any more
  const { query, list } = prQuery([...wanted.values()].filter((p) => known.get(p.url)?.state !== "merged").slice(0, 50));
  if (!list.length) return;
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "holonet" },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`github ${res.status}`);
  // a PR the token cannot see comes back null, next to the ones it can
  const body = (await res.json()) as { data?: Record<string, { pullRequest?: PrNode | null } | null> };
  list.forEach((p, i) => {
    const node = body.data?.[`p${i}`]?.pullRequest;
    if (node) known.set(p.url, readPr(node));
  });
}

export const withPrStates = (sessions: Session[]): Session[] =>
  sessions.map((s) => (s.pr && known.has(s.pr.url) ? { ...s, pr: { ...s.pr, ...known.get(s.pr.url) } } : s));
