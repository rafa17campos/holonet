// What to do about a container's critical CVEs, from Prometheus to the mark on the map.

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Container } from "../shared/types.ts";

process.env.HOLONET_DATA_DIR = mkdtempSync(join(tmpdir(), "holonet-fix-"));
const { fixAction, fixUrgent, fixWaiting, hasCves } = await import("../shared/fix.ts");
const { collectInfra } = await import("../server/infra.ts");
const { saveSettings, settings } = await import("../server/settings.ts");
Object.assign(globalThis, { localStorage: { getItem: () => "en", setItem: () => undefined } });
const { fixShort, fixText, worstText } = await import("../web/src/i18n.ts");
const { hostIssues } = await import("../web/src/issues.ts");
const { containerTask } = await import("../web/src/tasks.ts");
const { snooze, snoozes, updateKey, withSnoozes } = await import("../server/snooze.ts");

const vulns = (fixableCritical: number, exploited?: number) => ({ critical: 1, high: 0, medium: 0, low: 0, fixableCritical, fixableHigh: 0, ...(exploited ? { exploited } : {}) });
const update = { tag: "2.0", kind: "major" };

test("the list of CVEs has the critical and high ones, and a lesser one that is being exploited", () => {
  const some = (over: Partial<NonNullable<Container["vulns"]>>) => hasCves({ vulns: { ...vulns(0), critical: 0, ...over }, update: null });
  assert.deepEqual([some({ critical: 1 }), some({ high: 1 }), some({ medium: 3, exploited: 1 }), some({ medium: 3 }), hasCves({ vulns: null, update: null })], [true, true, true, false, false]);
});

test("a patched critical CVE is red only when there is something to do, or it is being exploited", () => {
  const says = (c: Pick<Container, "vulns" | "update" | "built" | "updateSnoozed">) => [fixAction(c), fixUrgent(c), fixWaiting(c)];
  assert.deepEqual(says({ vulns: vulns(1), update }), ["update", true, false]);
  assert.deepEqual(says({ vulns: vulns(1), update: null, built: true }), ["rebuild", true, false]);
  assert.deepEqual(says({ vulns: vulns(1), update: null }), ["wait", false, true]);
  assert.deepEqual(says({ vulns: vulns(1), update: null, updateSnoozed: true }), ["snoozed", false, true]);
  assert.deepEqual(says({ vulns: vulns(1, 1), update: null }), ["wait", true, false]);
  assert.deepEqual(says({ vulns: vulns(0), update }), [null, false, false], "nobody has patched it");
  assert.deepEqual(says({ vulns: vulns(0, 1), update: null }), ["wait", true, false], "exploited counts whatever its severity, patched or not");
  assert.deepEqual(says({ vulns: null, update }), [null, false, false]);
});

test("collectInfra tells the images built on the machine and the exploited CVEs", async (ctx) => {
  assert.ok(saveSettings({
    ...settings(), prometheusUrl: "http://prometheus.test",
    hosts: [{ id: "server1", role: { es: "", en: "" }, place: null, lanIp: null, nodeJob: null, winJob: null, ohmJob: null, wudWatcher: "server1", diskMount: null, memNormal: null }],
  }).ok);
  let failing = "";
  let kev = "2";
  const box = (name: string, over = {}) => ({ metric: { watcher: "server1", name, image_name: `acme/${name}`, image_tag_value: "1.0", image_tag_semver: "true", image_id: "sha256:id", image_digest_repo: "sha256:abc", status: "running", update_available: "false", result_tag: "1.0", result_digest: "undefined", ...over }, value: [0, "1"] });
  const of = (container: string, value: string, more = {}) => ({ metric: { host: "server1", container, ...more }, value: [0, value] });
  const local = { image_tag_value: "local", image_tag_semver: "false", result_tag: "local" };
  const boxes = [
    box("a-classic", { image_name: "library/app", image_digest_repo: "undefined", ...local }),
    box("b-containerd", { image_name: "library/app", image_digest_repo: "sha256:id", ...local }),
    box("c-newest"), // on its newest version WUD finds no digest either
    box("d-newest-containerd", { image_digest_repo: "sha256:id" }),
    box("e-official-containerd", { image_name: "library/postgres", image_digest_repo: "sha256:id" }),
    box("f-moving-containerd", { image_name: "library/postgres", image_digest_repo: "sha256:id", ...local, image_tag_value: "lts", result_digest: "sha256:id" }),
    box("g-old-wud", { image_digest_repo: undefined }),
  ];
  const ctxAnswers = (): Record<string, unknown[]> => ({
    wud_containers: boxes,
    vulnwatch_deployment_vulnerabilities_fixable: boxes.map((b) => of(b.metric.name, "1", { severity: "CRITICAL" })),
    vulnwatch_deployment_vulnerabilities_kev: [of("a-classic", "0"), of("c-newest", kev), of("unknown", "1")],
  });
  ctx.mock.method(globalThis, "fetch", async (url: string | URL) => {
    const q = new URL(url).searchParams.get("query")!;
    return q === failing ? new Response("", { status: 503 }) : Response.json({ status: "success", data: { result: ctxAnswers()[q] ?? [] } });
  });
  const read = async (prev: Parameters<typeof collectInfra>[0] = []) => (await collectInfra(prev)).hosts;
  const first = await read();
  assert.deepEqual(first[0].containers.map((c) => [c.name, fixAction(c)]), [
    ["a-classic", "rebuild"], ["b-containerd", "rebuild"], ["c-newest", "wait"], ["d-newest-containerd", "wait"], ["e-official-containerd", "wait"], ["f-moving-containerd", "wait"], ["g-old-wud", "wait"],
  ]);
  const exploited = (hosts: typeof first) => hosts[0].containers.map((c) => c.vulns?.exploited ?? 0);
  assert.deepEqual(exploited(first), [0, 0, 2, 0, 0, 0, 0]);
  failing = "vulnwatch_deployment_vulnerabilities_kev";
  assert.deepEqual(exploited(await read(first)), [0, 0, 2, 0, 0, 0, 0], "not knowing is not that nobody exploits it");
  failing = "";
  kev = "0";
  assert.deepEqual(exploited(await read(first)), [0, 0, 0, 0, 0, 0, 0]);
});

test("putting off the update of a container with a critical CVE is not being on the newest image", () => {
  const c: Container = { host: "server1", name: "web", image: "acme/web", tag: "1.0", status: "running", faction: "jawa", stack: null, update, vulns: vulns(1) };
  const hosts = [{ id: "server1", up: true, cpu: null, mem: null, disk: null, uptimeS: null, gpu: null, tunnelConnections: null, containers: [c], containersStale: null, tunnelStale: null, alerts: [] }];
  assert.equal(typeof snooze({ key: updateKey(c), for: "1w" }, hosts, [], "alice"), "object");
  assert.equal(fixAction(withSnoozes(hosts, [], snoozes()).hosts[0].containers[0]), "snoozed");
});

test("the words of each case: on the card, in the summary of the machine and in the task for Claude", () => {
  const box = (over: Partial<Container>): Container => ({ host: "server1", name: "web", image: "acme/web", tag: "1.0", status: "running", faction: "jawa", stack: null, update: null, vulns: vulns(1), ...over });
  const cases: [Container, RegExp, string, RegExp][] = [
    [box({ update }), /Update to 2\.0/, "1 critical CVE", /whether the new image removes them/],
    [box({ built: true }), /rebuilding/, "1 critical CVE · rebuild", /whether rebuilding it removes them/],
    [box({}), /^Wait/, "1 critical CVE · waiting for an image", /There is no newer image/],
    [box({ updateSnoozed: true }), /put off/, "1 critical CVE · put off", /update that was put off/],
    [box({ vulns: vulns(0, 1) }), /being exploited.*Wait/, "1 KEV · waiting for an image", /being exploited \(KEV\): 1/],
  ];
  for (const [c, long, short, task] of cases) {
    assert.match(fixText(c), long);
    assert.equal(fixShort(c), short);
    assert.match(containerTask(c), task);
  }
  assert.equal(worstText(box({})), "1 critical (1 patched)");
  assert.equal(worstText(box({ vulns: { ...vulns(0, 1), critical: 0, medium: 3 } })), "1 KEV", "not an empty line");
  assert.equal(fixText(box({ vulns: vulns(0) })) + fixShort(box({ vulns: vulns(0) })), "");
  const machine = { id: "server1", up: true, cpu: null, mem: null, disk: null, uptimeS: null, gpu: null, tunnelConnections: null, containers: cases.map(([c]) => c), containersStale: null, tunnelStale: null, alerts: [] };
  const said = hostIssues(machine, { hosts: [], health: [], trends: {}, settings: { hosts: [] } } as never).filter((i) => i.tone !== "upd").map((i) => `${i.tone}: ${i.text}`);
  assert.deepEqual(said, ["bad: 2 critical CVEs · 1 KEV", "warn: 1 critical CVE · waiting for an image", "warn: 1 critical CVE · put off"]);
});
