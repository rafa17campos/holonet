// Merges one pull request with the GitHub CLI of this machine, and deletes its
// branch if asked to. Here and not in holonet: merging takes a token that can write code,
// and the one in the container only reads.
//
// Everything is asked to GitHub again: what the page showed may be old.

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { MergeRules, Merged } from "../shared/types.ts";

const run = promisify(execFile);
const REPO_RE = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export class NotMerged extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** holonet waits for an answer until then (epoch ms): past it nothing new is started. One that does not say waits for ever. */
export const tooLate = (body: Record<string, unknown>) => typeof body.deadline === "number" && Date.now() > body.deadline;
/** The status of "it may have been done": holonet finds out by itself. */
export const NOT_KNOWN = 504;

/**
 * What GitHub, or gh before asking it, says when it has not merged and will not.
 * Anything else, also what is not known here, may come after having done it: it is looked into.
 */
const REFUSED = new RegExp(
  [
    "is not mergeable",
    "(Head|Base) branch was modified",
    "still a draft|in draft state",
    "merges are not allowed",
    "(review|checks?|conversation)\\b.* (is|are|must be) (required|expected|resolved)",
    "must have verified signatures",
    "Repository rule violations",
    "Changes must be made through",
    "refusing to allow",
    "Resource not accessible",
    "Could not resolve to a",
    "rate limit",
    "HTTP (401|403|404|422|429)\\b",
    "gh auth login",
  ].join("|"),
  "i",
);

export interface Gh {
  path: string;
  cwd: string;
  env: Record<string, string>;
  /** Between two looks at what GitHub is still working out. */
  waitMs?: number;
  /** Right before merging: throws when it must not be done any more. */
  start?: () => void;
}

/** LAUNCHER_MERGE (owners) and LAUNCHER_DEPLOYS (owner/name or owner/name#branch), separated by ","; LAUNCHER_MERGE_FORKS, 1 or nothing. */
export function parseRules(owners: string, deploys: string, forks = ""): MergeRules {
  const list = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);
  for (const o of list(owners)) if (!/^[A-Za-z0-9-]{1,39}$/.test(o)) throw new Error(`LAUNCHER_MERGE: "${o}" is not a GitHub user`);
  for (const r of list(deploys)) if (!REPO_RE.test(r.split("#")[0]) || /#(.*#|$)/.test(r)) throw new Error(`LAUNCHER_DEPLOYS: "${r}" is not owner/name or owner/name#branch`);
  if (!["", "0", "1"].includes(forks)) throw new Error(`LAUNCHER_MERGE_FORKS: "${forks}" is not 1 or 0`);
  return { owners: list(owners), deploys: list(deploys), forks: forks === "1" };
}

interface Pr {
  state: string;
  isDraft: boolean;
  mergeable: string;
  headRefOid: string;
  headRefName: string;
  baseRefName: string;
  isCrossRepository: boolean;
  statusCheckRollup: { state: string } | null;
}

const PR = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { deleteBranchOnMerge pullRequest(number: $number) {
  state isDraft mergeable headRefOid headRefName baseRefName isCrossRepository statusCheckRollup { state } } } }`;
/** Where the branch is and who builds on it, in one look: it is the last thing seen before deleting it. */
const BRANCH = `query($owner: String!, $name: String!, $number: Int!, $branch: String!) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { headRef { target { oid } } } pullRequests(states: OPEN, baseRefName: $branch) { totalCount } } }`;

export async function merge(body: Record<string, unknown>, rules: MergeRules, gh: Gh): Promise<Merged> {
  const { repo, number, head, base, deleteBranch } = body;
  if (typeof repo !== "string" || !REPO_RE.test(repo) || !Number.isSafeInteger(number) || Number(number) < 1 || typeof head !== "string" || !/^[0-9a-f]{40,64}$/.test(head) || typeof base !== "string" || typeof deleteBranch !== "boolean") throw new NotMerged(400, "bad pull request");
  const [owner, name] = repo.split("/");
  if (!rules.owners.some((o) => o.toLowerCase() === owner.toLowerCase())) throw new NotMerged(403, `merging in ${owner}'s repositories is not allowed here`);

  const call = async (args: string[]) => (await run(gh.path, args, { cwd: gh.cwd, env: { ...gh.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }, timeout: 30_000 })).stdout;
  const query = async <T>(text: string, extra: string[]): Promise<T> => {
    const out = JSON.parse(await call(["api", "graphql", "-f", `query=${text}`, "-f", `owner=${owner}`, "-f", `name=${name}`, ...extra]));
    return out.data.repository as T;
  };
  let autoDelete = false;
  const look = async (): Promise<Pr> => {
    // one that does not exist is an error of gh, in its own words
    const found = await query<{ deleteBranchOnMerge: boolean; pullRequest: Pr }>(PR, ["-F", `number=${number}`]);
    autoDelete = found.deleteBranchOnMerge;
    return found.pullRequest;
  };
  const pause = () => new Promise((r) => setTimeout(r, gh.waitMs ?? 2000));

  let pr = await look();
  // after each push to the base GitHub works this out again, when somebody asks
  for (let i = 0; i < 5 && pr.state === "OPEN" && pr.mergeable === "UNKNOWN"; i++) {
    await pause();
    pr = await look();
  }
  const why =
    pr.state !== "OPEN" ? `it is already ${pr.state.toLowerCase()}`
    : pr.isCrossRepository && !rules.forks ? "it comes from a fork, and those are not merged from here"
    : pr.headRefOid !== head ? "it has new commits since you looked"
    : pr.baseRefName !== base ? "it goes into another branch since you looked"
    : !deleteBranch && autoDelete && !pr.isCrossRepository ? "this repository deletes merged branches by itself: it cannot be kept"
    : pr.isDraft ? "it is a draft"
    : pr.statusCheckRollup?.state !== "SUCCESS" ? "its checks are not green"
    : pr.mergeable === "CONFLICTING" ? "it has conflicts"
    : pr.mergeable !== "MERGEABLE" ? "GitHub has not worked out yet whether it has conflicts: try again in a moment"
    : null;
  if (why) throw new NotMerged(409, why);

  if (tooLate(body)) throw new NotMerged(503, "GitHub took too long to answer: nothing was merged");
  gh.start?.();
  try {
    await call(["pr", "merge", String(number), "--repo", repo, "--squash", "--match-head-commit", head]);
  } catch (err) {
    // an answer that got lost is not a merge that failed
    const now = await look().catch(() => null);
    if (now?.state !== "MERGED" || now.headRefOid !== head) {
      const { killed, stderr } = err as { killed?: boolean; stderr?: string };
      throw !killed && REFUSED.test(stderr ?? "") ? err : new NotMerged(NOT_KNOWN, `it may have been merged: ${said(err)}`);
    }
  }
  const after = await look().catch(() => null);
  if (after && after.state !== "MERGED") throw new NotMerged(NOT_KNOWN, "GitHub took it but has not merged it yet (a merge queue?)");

  // merged from here on: whatever happens with the branch is only told
  return { merged: true, branch: await dropBranch().catch((err) => (console.error(`branch of ${repo} #${number} not deleted: ${said(err)}`), "failed" as const)) };

  async function dropBranch(): Promise<Merged["branch"]> {
    if (!deleteBranch) return "kept";
    if (pr.isCrossRepository) return "fork";
    // GitHub is at it, and points the ones on top of it elsewhere
    if (autoDelete) return "deleted";
    const now = await query<{ pullRequest: { headRef: { target: { oid: string } } | null }; pullRequests: { totalCount: number } }>(BRANCH, ["-F", `number=${number}`, "-f", `branch=${pr.headRefName}`]);
    if (!now.pullRequest.headRef) return "deleted";
    if (now.pullRequest.headRef.target.oid !== head) return "moved";
    // deleting it would close the pull requests on top of it
    if (now.pullRequests.totalCount) return "stacked";
    await call(["api", "-X", "DELETE", `repos/${repo}/git/refs/heads/${pr.headRefName.split("/").map(encodeURIComponent).join("/")}`]);
    return "deleted";
  }
}

/** What a program said, or how it ended if it said nothing. Never its command line, which execFile puts in the message. */
export function said(err: unknown): string {
  const { cmd, code, signal, killed, stderr, message } = err as Error & { cmd?: string; code?: number | string; signal?: string | null; killed?: boolean; stderr?: string };
  const silent =
    cmd === undefined ? message
    : killed || signal ? `it was stopped${signal ? ` (${signal})` : ""} and said nothing`
    : typeof code === "number" ? `it ended with code ${code} and said nothing`
    : `it could not be run (${code})`;
  return (stderr?.trim() || silent).split("\n")[0].slice(0, 400);
}
