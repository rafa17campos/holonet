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

export interface Gh {
  path: string;
  cwd: string;
  env: Record<string, string>;
  /** Between two looks at what GitHub is still working out. */
  waitMs?: number;
}

/** LAUNCHER_MERGE (owners) and LAUNCHER_DEPLOYS (owner/name), separated by ",". */
export function parseRules(owners: string, deploys: string): MergeRules {
  const list = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);
  for (const o of list(owners)) if (!/^[A-Za-z0-9-]{1,39}$/.test(o)) throw new Error(`LAUNCHER_MERGE: "${o}" is not a GitHub user or organization`);
  for (const r of list(deploys)) if (!REPO_RE.test(r)) throw new Error(`LAUNCHER_DEPLOYS: "${r}" is not owner/name`);
  return { owners: list(owners), deploys: list(deploys) };
}

interface Pr {
  state: string;
  isDraft: boolean;
  mergeable: string;
  headRefOid: string;
  headRefName: string;
  isCrossRepository: boolean;
  headRef: { target: { oid: string } } | null;
  statusCheckRollup: { state: string } | null;
}

const PR = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) {
  state isDraft mergeable headRefOid headRefName isCrossRepository headRef { target { oid } } statusCheckRollup { state } } } }`;
const STACKED = `query($owner: String!, $name: String!, $branch: String!) { repository(owner: $owner, name: $name) { pullRequests(states: OPEN, baseRefName: $branch) { totalCount } } }`;

export async function merge(body: Record<string, unknown>, rules: MergeRules, gh: Gh): Promise<Merged> {
  const { repo, number, head, deleteBranch } = body;
  if (typeof repo !== "string" || !REPO_RE.test(repo) || !Number.isSafeInteger(number) || Number(number) < 1 || typeof head !== "string" || !/^[0-9a-f]{40,64}$/.test(head) || typeof deleteBranch !== "boolean") throw new NotMerged(400, "bad pull request");
  const [owner, name] = repo.split("/");
  if (!rules.owners.some((o) => o.toLowerCase() === owner.toLowerCase())) throw new NotMerged(403, `merging in ${owner}'s repositories is not allowed here`);

  const call = async (args: string[]) => (await run(gh.path, args, { cwd: gh.cwd, env: { ...gh.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1" }, timeout: 30_000 })).stdout;
  const query = async <T>(text: string, extra: string[]): Promise<T> => {
    const out = JSON.parse(await call(["api", "graphql", "-f", `query=${text}`, "-f", `owner=${owner}`, "-f", `name=${name}`, ...extra]));
    return out.data.repository as T;
  };
  const look = async (): Promise<Pr> => {
    const pr = (await query<{ pullRequest: Pr | null }>(PR, ["-F", `number=${number}`])).pullRequest;
    if (!pr) throw new NotMerged(404, "there is no such pull request");
    return pr;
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
    : pr.headRefOid !== head ? "it has new commits since you looked"
    : pr.isDraft ? "it is a draft"
    : pr.statusCheckRollup?.state !== "SUCCESS" ? "its checks are not green"
    : pr.mergeable === "CONFLICTING" ? "it has conflicts"
    : pr.mergeable !== "MERGEABLE" ? "GitHub has not worked out yet whether it has conflicts: try again in a moment"
    : null;
  if (why) throw new NotMerged(409, why);

  try {
    await call(["pr", "merge", String(number), "--repo", repo, "--squash", "--match-head-commit", head]);
  } catch (err) {
    // an answer that got lost is not a merge that failed
    const now = await look().catch(() => null);
    if (now?.state !== "MERGED" || now.headRefOid !== head) throw err;
  }
  const after = await look().catch(() => null);
  if (after && after.state !== "MERGED") throw new NotMerged(502, "GitHub took it but has not merged it yet (a merge queue?)");

  // merged from here on: whatever happens with the branch is only told
  return { merged: true, branch: await dropBranch().catch((err) => (console.error(`branch of ${repo} #${number} not deleted: ${said(err)}`), "failed" as const)) };

  async function dropBranch(): Promise<Merged["branch"]> {
    if (!deleteBranch) return "kept";
    if (pr.isCrossRepository) return "fork";
    const now = after ?? (await look());
    // the repository deletes them by itself
    if (!now.headRef) return "deleted";
    if (now.headRef.target.oid !== head) return "moved";
    // deleting it would close the pull requests on top of it
    if ((await query<{ pullRequests: { totalCount: number } }>(STACKED, ["-f", `branch=${pr.headRefName}`])).pullRequests.totalCount) return "stacked";
    await call(["api", "-X", "DELETE", `repos/${repo}/git/refs/heads/${pr.headRefName.split("/").map(encodeURIComponent).join("/")}`]);
    return "deleted";
  }
}

/** What a program said, without the command line execFile puts in its message. */
export const said = (err: unknown) => String((err as { stderr?: string }).stderr || (err as Error).message).trim().split("\n")[0].slice(0, 400);
