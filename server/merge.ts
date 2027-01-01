// Merging a pull request from the page: an owner, a passkey for that very
// commit, and the launcher (launcher/merge.ts), which has the rights. When it
// does not say how it went, GitHub does.

import type { MergeAnswer, MergeRef, MergeState, Merged } from "../shared/types.ts";
import { canMerge } from "../shared/pulls.ts";
import { audit, confirmed, type Who } from "./auth.ts";
import { CONFIG } from "./config.ts";
import { db } from "./db.ts";
import { dropPull, pullNow } from "./github.ts";
import { GIVE_UP_MS } from "./jobs.ts";
import { JobError, NotKnown, ask, launcherReady } from "./launcher.ts";
import type { Site } from "./passkeys.ts";
import { snapshot } from "./state.ts";
import { mergeKey, readMerge } from "./tasks.ts";
import { notify } from "./telegram.ts";

interface Row {
  id: number;
  user: string;
  ref: string;
  title: string;
  url: string;
  status: "asked" | "merged" | "failed";
  branch: Merged["branch"] | null;
  error: string | null;
  settle_at: number | null;
}
const unsettled = () => db().prepare("SELECT * FROM merges WHERE status = 'asked'").all() as unknown as Row[];

function isMerged(id: number, user: string, ref: MergeRef, pull: { title: string; url: string }, branch: Merged["branch"], late = false): void {
  db().prepare("UPDATE merges SET status = 'merged', branch = ?, error = NULL, settle_at = NULL WHERE id = ?").run(branch, id);
  audit(user, "pull_merged", { ...ref, branch, ...(late ? { late } : {}) });
  notify(`Holonet: ${user} merged ${ref.repo} #${ref.number} into ${ref.base}: ${pull.title}`);
  dropPull(pull.url);
}
function isNot(id: number, user: string, ref: MergeRef, error: string, late = false): void {
  db().prepare("UPDATE merges SET status = 'failed', error = ?, settle_at = NULL WHERE id = ?").run(error, id);
  audit(user, "merge_failed", { ...ref, error, ...(late ? { late } : {}) });
}

/** A restart in the middle of a merge, maybe the one it brought: nobody is waiting for the launcher to say how it went. */
export function resumeMerges(): void {
  db().prepare("UPDATE merges SET settle_at = at + ? WHERE status = 'asked' AND settle_at IS NULL").run(CONFIG.launcherWaitMs + CONFIG.launcherLateMs);
}

/** Finds out from GitHub about the merges nobody said the end of. */
export async function settleMerges(): Promise<void> {
  for (const r of unsettled()) {
    if (r.settle_at === null) continue;
    const ref = JSON.parse(r.ref) as MergeRef;
    const name = `${ref.repo} #${ref.number}`;
    // before asking: what is merged while it answers is for the next time
    const at = Date.now();
    const now = await pullNow(ref.repo, ref.number).catch(() => null);
    if (now?.state === "MERGED" && now.head === ref.head) isMerged(r.id, r.user, ref, r, "unknown", true);
    else if (now && (now.state !== "OPEN" || at > r.settle_at)) {
      const error = now.state === "MERGED" ? "it was merged at another commit" : now.state === "CLOSED" ? "it was closed without merging" : "it took too long and was not merged";
      isNot(r.id, r.user, ref, error, true);
      notify(`Holonet: ${r.user} tried to merge ${name} and it failed: ${error}`);
    } else if (at > r.settle_at + GIVE_UP_MS) {
      // failed, but with its settle_at: that is how it is told from one that is known to have failed
      db().prepare("UPDATE merges SET status = 'failed', error = 'GitHub did not say' WHERE id = ?").run(r.id);
      audit(r.user, "merge_unknown", { ...ref, error: "GitHub did not say" });
      notify(`Holonet: nobody could say whether ${name}, which ${r.user} asked to merge, was merged.`);
    }
  }
}

/** How one that was asked for is going; null when there is no such. */
export function mergeState(id: number): MergeState | null {
  const r = db().prepare("SELECT * FROM merges WHERE id = ?").get(id) as unknown as Row | undefined;
  if (!r) return null;
  return { state: r.status === "asked" ? "checking" : r.status === "failed" && r.settle_at !== null ? "unknown" : r.status, branch: r.branch, error: r.error };
}

export async function mergePull(who: Who, body: Record<string, unknown>, site: Site): Promise<MergeAnswer> {
  const ref = readMerge(body.pull);
  if (!ref) throw new JobError(400, "unknown pull request");
  if (!confirmed(who, `merge:${mergeKey(ref)}`, body.proof, site)) throw new JobError(403, "not confirmed");
  if (!launcherReady()) throw new JobError(503, "the launcher is not running");
  const st = snapshot();
  const pull = st.pulls.find((p) => p.repo === ref.repo && p.number === ref.number);
  if (!pull) throw new JobError(409, "it is not open any more");
  if (pull.head !== ref.head) throw new JobError(409, "it has new commits since you looked");
  if (pull.base !== ref.base) throw new JobError(409, "it goes into another branch since you looked");
  if (!canMerge(pull, st)) throw new JobError(409, "it is not ready to merge, or a session is at work on it");
  if (unsettled().some((r) => r.url === pull.url)) throw new JobError(409, "it is not known yet how the last try went");
  // written down first: whatever happens while waiting, it is looked into
  const id = Number(db().prepare("INSERT INTO merges (at, user, ref, title, url, status) VALUES (?, ?, ?, ?, ?, 'asked')").run(Date.now(), who.user, JSON.stringify(ref), pull.title, pull.url).lastInsertRowid);
  let done: Merged;
  try {
    done = (await ask("/merge", { ...ref })) as unknown as Merged;
  } catch (err) {
    const error = (err as Error).message;
    if (!(err instanceof NotKnown)) {
      isNot(id, who.user, ref, error);
      throw err;
    }
    db().prepare("UPDATE merges SET error = ?, settle_at = ? WHERE id = ?").run(error, Date.now() + CONFIG.launcherLateMs, id);
    audit(who.user, "merge_unknown", { ...ref, error });
    return { checking: id };
  }
  isMerged(id, who.user, ref, pull, done.branch);
  return done;
}
