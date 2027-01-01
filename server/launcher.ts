// Talks to the launcher (launcher/main.ts), the program on the host that does
// what a container cannot, over its Unix socket.

import { existsSync, statSync } from "node:fs";
import { request } from "node:http";
import { dirname } from "node:path";
import { CONFIG } from "./config.ts";

export class JobError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** It was asked and did not say how it went: it may have been done, or still be. */
export class NotKnown extends JobError {}
/** It tried and it went wrong. */
class Broke extends JobError {}
export const OLDER = "the launcher is older than holonet: restart it";
/** It has never heard of what it was asked. */
export class TooOld extends JobError {
  constructor() {
    super(502, OLDER);
  }
}
/** Older ones start things however late it is, and call failed what they do not know. Throws when it does not answer: nothing has been asked for yet. */
export async function honoursDeadlines(): Promise<boolean> {
  try {
    return (await ask("/merge", undefined, CONFIG.launcherSoonMs)).deadlines === true;
  } catch (err) {
    if (err instanceof TooOld) return false;
    throw new JobError(502, (err as Error).message);
  }
}
/** Is this error not the end of it? `sure`: the launcher honours deadlines. */
export const mayBeDone = (err: unknown, sure: boolean) => err instanceof NotKnown || (!sure && err instanceof Broke);
/** Errors of a socket nobody was listening at: nothing was asked. */
const UNHEARD = ["ENOENT", "ECONNREFUSED", "EACCES", "ENOTDIR"];

export const launcherReady = () => CONFIG.launcherSocket !== "" && existsSync(CONFIG.launcherSocket);
/** There is one, its folder is here, but it is not running. Without one, docker-compose.yml puts /dev/null in the folder's place. */
export const launcherDown = () => CONFIG.launcherSocket !== "" && !launcherReady() && (statSync(dirname(CONFIG.launcherSocket), { throwIfNoEntry: false })?.isDirectory() ?? false);

/** A POST with a body, a GET without it. A POST says until when it is waited for: the launcher starts nothing later than that. */
export function ask(path: string, body?: Record<string, unknown>, timeout = CONFIG.launcherWaitMs): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: CONFIG.launcherSocket, path, method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json" }, timeout }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (text += d));
      res.on("end", () => {
        let out: Record<string, unknown> = {};
        try {
          out = JSON.parse(text);
        } catch {
          // below
        }
        if (res.statusCode === 200) resolve(out);
        else if (res.statusCode === 404) reject(new TooOld());
        else if (res.statusCode === 504) reject(new NotKnown(504, String(out.error ?? "the launcher does not know")));
        else if (res.statusCode === 502) reject(new Broke(502, String(out.error ?? "launcher: HTTP 502")));
        else reject(new JobError(res.statusCode === 429 ? 429 : 502, String(out.error ?? `launcher: HTTP ${res.statusCode}`)));
      });
      res.on("error", (err) => reject(new NotKnown(504, `the launcher did not finish its answer (${err.message})`)));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err) => {
      const code = (err as NodeJS.ErrnoException).code ?? err.message;
      const said = `the launcher did not answer (${code})`;
      reject(UNHEARD.includes(code) ? new JobError(502, said) : new NotKnown(504, said));
    });
    req.end(body === undefined ? undefined : JSON.stringify({ ...body, deadline: Date.now() + timeout }));
  });
}
