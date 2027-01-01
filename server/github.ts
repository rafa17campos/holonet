// The state of the pull requests that sessions opened: open, merged, checks.
// Optional: without a token file nothing is asked and the cards show the bare link.

import { readFileSync } from "node:fs";
import type { MergeRules, OpenPull, PullRequest, Session } from "../shared/types.ts";
import { deploysFrom } from "../shared/pulls.ts";
import { CONFIG } from "./config.ts";
import { db } from "./db.ts";
import { ask, launcherReady } from "./launcher.ts";

type PrState = Pick<PullRequest, "state" | "checks">;
const known = new Map<string, PrState>();
const NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

interface PrNode {
  state?: string;
  isDraft?: boolean;
  // Not the one of `commits(last: 1)`: that is the last by date, which need not be the head.
  statusCheckRollup?: { state?: string } | null;
}

/** A GraphQL pull request node in our words. */
export function readPr(node: PrNode): PrState {
  const rollup = node.statusCheckRollup?.state;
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
    return `p${i}: repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${p.number}) { state isDraft statusCheckRollup { state } } }`;
  });
  return { query: `{ ${parts.join(" ")} }`, list };
}

/** Whether there is a token to ask with; throws when its file cannot be read. */
export const githubOn = () => tokenNow() !== "";
const tokenNow = () => (CONFIG.githubTokenFile ? readFileSync(CONFIG.githubTokenFile, "utf8").trim() : "");

/** Errors next to some data are about what the token cannot see: only an answer without data fails. */
async function graphql<T>(token: string, query: string): Promise<T> {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "holonet" },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`github ${res.status}`);
  const body = (await res.json()) as { data?: T | null; errors?: { message?: string }[] };
  if (!body.data) throw new Error(`github: ${body.errors?.[0]?.message ?? "no data"}`);
  return body.data;
}

export async function refreshPrs(sessions: Session[]): Promise<void> {
  const token = tokenNow();
  if (!token) return;
  const wanted = new Map<string, PullRequest>();
  for (const s of sessions) if (s.pr) wanted.set(s.pr.url, s.pr);
  for (const url of known.keys()) if (!wanted.has(url)) known.delete(url);
  // a merged one does not change any more
  const { query, list } = prQuery([...wanted.values()].filter((p) => known.get(p.url)?.state !== "merged").slice(0, 50));
  if (!list.length) return;
  // a PR the token cannot see comes back null, next to the ones it can
  const data = await graphql<Record<string, { pullRequest?: PrNode | null } | null>>(token, query);
  list.forEach((p, i) => {
    const node = data[`p${i}`]?.pullRequest;
    if (node) known.set(p.url, readPr(node));
  });
}

export const withPrStates = (sessions: Session[]): Session[] =>
  sessions.map((s) => (s.pr && known.has(s.pr.url) ? { ...s, pr: { ...s.pr, ...known.get(s.pr.url) } } : s));

// --- every open pull request ------------------------------------------------------------

interface PullNode extends PrNode {
  number: number;
  title: string;
  url: string;
  updatedAt: string;
  mergeable?: string;
  headRefOid: string;
  baseRefName: string;
  isCrossRepository?: boolean;
  author?: { login?: string } | null;
}
interface OwnRepos {
  viewer: { repositories: { nodes: { nameWithOwner: string; deleteBranchOnMerge?: boolean; pullRequests: { nodes: PullNode[] } }[] } };
}

let pulls: Omit<OpenPull, "merge" | "merging">[] = [];
const NO_RULES: MergeRules = { owners: [], deploys: [], forks: false };
let rules = NO_RULES;
export const openPulls = (): OpenPull[] => {
  const on = launcherReady();
  const mine = (repo: string) => rules.owners.some((o) => repo.toLowerCase().startsWith(`${o.toLowerCase()}/`));
  const merging = new Set((db().prepare("SELECT url FROM merges WHERE status = 'asked'").all() as { url: string }[]).map((r) => r.url));
  return pulls.map((p) => ({ ...p, ...(merging.has(p.url) ? { merging: true as const } : {}), merge: !on || !mine(p.repo) || (p.fork && !rules.forks) ? null : deploysFrom(rules.deploys, p) ? "deploys" : "merges" }));
};
/** Merged from here, until GitHub's answers stop listing them as open: one may have been asked for before. */
const merged = new Set<string>();
/** One that was just merged: no need to wait for the next round to stop showing it. */
export function dropPull(url: string): void {
  merged.add(url);
  pulls = pulls.filter((p) => p.url !== url);
}

const PULLS = `{ viewer { repositories(first: 100, ownerAffiliations: [OWNER], isArchived: false, orderBy: { field: PUSHED_AT, direction: DESC }) { nodes { nameWithOwner deleteBranchOnMerge
  pullRequests(states: OPEN, first: 30, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number title url state isDraft updatedAt mergeable headRefOid baseRefName isCrossRepository author { login } statusCheckRollup { state } } } } } } }`;

export function readPulls(data: OwnRepos): Omit<OpenPull, "merge">[] {
  return data.viewer.repositories.nodes
    .flatMap((r) =>
      r.pullRequests.nodes.map((n) => {
        const { state, checks } = readPr(n);
        return { repo: r.nameWithOwner, number: n.number, title: n.title, url: n.url, draft: state === "draft", author: n.author?.login ?? null, fork: n.isCrossRepository === true, updatedAt: Date.parse(n.updatedAt), checks, conflict: n.mergeable === "CONFLICTING", head: n.headRefOid, base: n.baseRefName, autoDelete: r.deleteBranchOnMerge === true };
      }),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The open pull requests of the repositories the token's user owns. */
export async function refreshPulls(): Promise<void> {
  const token = tokenNow();
  if (!token) return;
  // an older launcher, or one that was not told it may merge, has no answer: no button then
  rules = launcherReady() ? await ask("/merge").then((r) => r as unknown as MergeRules, () => NO_RULES) : NO_RULES;
  const data = await graphql<OwnRepos>(token, PULLS);
  const open = readPulls(data);
  pulls = open.filter((p) => !merged.has(p.url));
  for (const url of merged) if (!open.some((p) => p.url === url)) merged.delete(url);
}

interface PullNow {
  state: "OPEN" | "CLOSED" | "MERGED";
  headRefOid: string;
  isInMergeQueue: boolean;
  autoMergeRequest: object | null;
}
/** How one pull request is right now; `queued`: GitHub will merge it when its turn comes. Throws when it does not say. */
export async function pullNow(repo: string, number: number): Promise<{ state: PullNow["state"]; head: string; queued: boolean }> {
  const token = tokenNow();
  const [owner, name] = repo.split("/");
  if (!token || !NAME_RE.test(owner) || !NAME_RE.test(name)) throw new Error("no GitHub token");
  const data = await graphql<{ repository: { pullRequest: PullNow | null } | null }>(token, `{ repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${number}) { state headRefOid isInMergeQueue autoMergeRequest { enabledAt } } } }`);
  const pr = data.repository?.pullRequest;
  if (!pr) throw new Error(`github: ${repo} #${number} cannot be seen`);
  return { state: pr.state, head: pr.headRefOid, queued: pr.isInMergeQueue || pr.autoMergeRequest !== null };
}

// --- the pull request of a branch -------------------------------------------------------

export interface BranchPr {
  number: number;
  url: string;
  state: NonNullable<PullRequest["state"]>;
  /** The commit it is at, or was when it was merged. */
  head: string;
}

/** How many branches go in one query. */
const BRANCHES = 60;

/**
 * The newest pull request of each branch, by "owner/name#branch": null when
 * GitHub says it has none, nothing at all when it does not say.
 */
export async function branchPrs(branches: { slug: string; branch: string }[]): Promise<Map<string, BranchPr | null>> {
  const token = tokenNow();
  const list = branches.filter((b) => b.slug.split("/").every((x) => NAME_RE.test(x)));
  const out = new Map<string, BranchPr | null>();
  for (let i = 0; token && i < list.length; i += BRANCHES) {
    try {
      for (const [k, pr] of await askBranches(token, list.slice(i, i + BRANCHES))) out.set(k, pr);
    } catch (err) {
      // the others may do better
      console.error("pull requests of the worktrees:", (err as Error).message);
    }
  }
  return out;
}

async function askBranches(token: string, list: { slug: string; branch: string }[]): Promise<Map<string, BranchPr | null>> {
  const out = new Map<string, BranchPr | null>();
  const parts = list.map(({ slug, branch }, i) => {
    const [owner, name] = slug.split("/");
    return `b${i}: repository(owner: "${owner}", name: "${name}") { pullRequests(headRefName: ${JSON.stringify(branch)}, first: 1, orderBy: { field: CREATED_AT, direction: DESC }) { nodes { number url state isDraft headRefOid } } }`;
  });
  const data = await graphql<Record<string, { pullRequests: { nodes: (PrNode & { number: number; url: string; headRefOid: string })[] } | null } | null>>(token, `{ ${parts.join(" ")} }`);
  list.forEach(({ slug, branch }, i) => {
    // A repository the token cannot see comes back empty: that is not "it has none".
    const nodes = data[`b${i}`]?.pullRequests?.nodes;
    if (!nodes) return;
    const [n] = nodes;
    out.set(`${slug}#${branch}`, n ? { number: n.number, url: n.url, state: readPr(n).state!, head: n.headRefOid } : null);
  });
  return out;
}
