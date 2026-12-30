// What can be done about a container's critical CVEs. "Fixable" only says that
// a patched package exists somewhere; what matters is whether there is an image
// with it to install, and that depends on where the image comes from.

import type { Container } from "./types.ts";

export type FixAction =
  | "update" // there is a newer image, which may bring the patch
  | "rebuild" // built on the machine: nobody else will publish it
  | "snoozed" // there was a newer image and somebody said "not now"
  | "wait"; // already on the newest image, and it does not have the patch

type Fixable = Pick<Container, "vulns" | "update" | "built" | "updateSnoozed">;

/** The way out of its patched critical CVEs, or null when it has none. */
export function fixAction(c: Fixable): FixAction | null {
  if (!c.vulns?.fixableCritical) return null;
  if (c.update) return "update";
  if (c.updateSnoozed) return "snoozed";
  return c.built ? "rebuild" : "wait";
}

/** Worth a red mark: something to do today, or a CVE that is being exploited while it waits. */
export function fixUrgent(c: Fixable): boolean {
  const action = fixAction(c);
  return action === "update" || action === "rebuild" || (action !== null && Boolean(c.vulns!.exploited));
}

/** Patched critical CVEs with nothing to install yet. */
export const fixWaiting = (c: Fixable): boolean => fixAction(c) !== null && !fixUrgent(c);
