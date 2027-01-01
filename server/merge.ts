// Merging a pull request from the page: an owner, a passkey for that very
// commit, and the launcher (launcher/merge.ts), which has the rights.

import type { Merged } from "../shared/types.ts";
import { canMerge } from "../shared/pulls.ts";
import { audit, confirmed, type Who } from "./auth.ts";
import { dropPull } from "./github.ts";
import { JobError, ask, launcherReady } from "./launcher.ts";
import type { Site } from "./passkeys.ts";
import { snapshot } from "./state.ts";
import { mergeKey, readMerge } from "./tasks.ts";
import { notify } from "./telegram.ts";

export async function mergePull(who: Who, body: Record<string, unknown>, site: Site): Promise<Merged> {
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
  const name = `${ref.repo} #${ref.number}`;
  let done: Merged;
  try {
    done = (await ask("/merge", ref)) as unknown as Merged;
  } catch (err) {
    const error = (err as Error).message;
    audit(who.user, "merge_failed", { ...ref, error });
    throw err;
  }
  audit(who.user, "pull_merged", { ...ref, branch: done.branch });
  notify(`Holonet: ${who.user} merged ${name} into ${ref.base}: ${pull.title}`);
  dropPull(pull.url);
  return done;
}
