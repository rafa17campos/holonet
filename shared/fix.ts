// What can be done about the CVEs of a container that call for something: the
// critical ones somebody has patched, and any that is being exploited. That a
// patched package exists is not enough; what matters is whether there is an
// image with it to install, and that depends on where the image comes from.

import type { Container } from "./types.ts";

export type FixAction =
  | "update" // there is a newer image, which may bring the patch
  | "rebuild" // built on the machine: nobody else will publish it
  | "snoozed" // there was a newer image and somebody said "not now"
  | "wait"; // already on the newest image, and it does not have the patch

type Fixable = Pick<Container, "vulns" | "update" | "built" | "updateSnoozed">;

/** The way out, or null when no CVE of it calls for anything. */
export function fixAction(c: Fixable): FixAction | null {
  if (!c.vulns?.fixableCritical && !c.vulns?.exploited) return null;
  if (c.update) return "update";
  if (c.updateSnoozed) return "snoozed";
  return c.built ? "rebuild" : "wait";
}

/** Worth a red mark: something to do today, or a CVE that is being exploited, whatever its severity. */
export function fixUrgent(c: Fixable): boolean {
  const action = fixAction(c);
  return action === "update" || action === "rebuild" || (action !== null && Boolean(c.vulns!.exploited));
}

/** Patched critical CVEs with nothing to install yet. */
export const fixWaiting = (c: Fixable): boolean => fixAction(c) !== null && !fixUrgent(c);

/** Critical or high CVEs, or any that calls for something: worth a row in the list of them. */
export const hasCves = (c: Fixable): boolean => Boolean(c.vulns && (c.vulns.critical || c.vulns.high)) || fixAction(c) !== null;
