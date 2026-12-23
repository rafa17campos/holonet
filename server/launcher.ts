// Talks to the launcher (launcher/main.ts), the program on the host that does
// what a container cannot, over its Unix socket.

import { existsSync } from "node:fs";
import { request } from "node:http";
import { CONFIG } from "./config.ts";

export class JobError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const launcherReady = () => CONFIG.launcherSocket !== "" && existsSync(CONFIG.launcherSocket);

/** A POST with a body, a GET without it. */
export function ask(path: string, body?: unknown): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: CONFIG.launcherSocket, path, method: body === undefined ? "GET" : "POST", headers: { "Content-Type": "application/json" }, timeout: 100_000 }, (res) => {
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
        else reject(new JobError(res.statusCode === 429 ? 429 : 502, String(out.error ?? `launcher: HTTP ${res.statusCode}`)));
      });
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err) => reject(new JobError(502, `the launcher did not answer (${(err as NodeJS.ErrnoException).code ?? err.message})`)));
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
